# Game 2: "Смешные ответы" (id `funny`)

Read docs/SPEC.md first; its architecture, protocol, UI and pause/reconnect rules apply unchanged.

## Rules
- Min 3 connected players to start, max 10. 5 rounds; everybody gets the same prompt in a round.
- Phases per round: `write` (60 s) -> `vote` (30 s) -> `reveal` (10 s) -> `scoreboard` (5 s) -> next round;
  the last round goes from `reveal` straight to `final`.
- `write`: one answer, 1-80 characters after trimming and collapsing whitespace, no control characters.
  It cannot be changed. The phase ends early when every connected player has submitted.
- `vote`: answers are shown anonymously in shuffled order. A player cannot vote for their own answer.
  Votes per player: 2 when there are 5 or more answers, otherwise 1. All votes are sent together, for
  distinct answers; sending fewer than allowed (at least 1) is fine. Players who wrote nothing may vote.
  The phase ends early when every connected player who has something to vote for has voted.
- 0 answers: skip `vote` and go to `reveal` with a "Никто ничего не придумал" screen, no points.
  1 answer: skip `vote`, the author gets a flat 100.
- Score: 100 per vote, plus 100 for each answer with the most votes in the round (ties all get it,
  minimum 1 vote). The last round is worth double, including the flat 100; the UI says so.
- Ties share a place. Disconnected players keep their score and their submitted answer.
- Prompts do not repeat within a room until the pool is exhausted.

## Secrecy
- During `write`, no view contains anyone's answer text except the recipient's own. The host sees who
  has submitted.
- During `vote`, no view reveals authorship or votes so far, not even through ordering or ids: answer
  ids are per-round indexes after the shuffle. A player's view marks only their own answer (`mine`)
  and their own votes. The host sees who has voted.
- `reveal`: author, voters and points for each answer, sorted by votes descending.

## Protocol
- `game:input` payload, validated by the game: `{type:'answer', text}` or `{type:'vote', ids:number[]}`.
- New error codes with Russian text: `own_answer`, `too_many_votes`. Reuse existing codes otherwise.
- Views form a discriminated union on `game` (`'quiz' | 'funny'`). Rename `QuizStanding` to `Standing`.
- `GameInfo` gains `minPlayers` and `description` (one short Russian line), and drops nothing.
  Room-level `canStart` becomes per game: each listed game carries `canStart` for the recipient.
  Starting with too few players still returns `not_enough_players`; its text must not name a number.

## Server structure
- `server/games/funny.ts`, prompts in `server/content/funny.ru.json` (already written, do not edit).
  Shape `{id, text}`; schema-checked at startup, ids and texts unique.
- Extract what quiz and funny genuinely share into `server/games/shared.ts`: pausable phase timer,
  shuffle, picking unused content from room memory, standings with shared places. Quiz must use it and
  behave exactly as before; the existing quiz tests must pass without changes to their assertions.
- Durations and round count are injectable through `createApp`, as for quiz.

## UI
- Move `Standings` into a shared host component, and the phone scoreboard/final into a shared phone
  component; quiz and funny use both. Host and phone switch on `game.game`.
- Lobby (host and VIP phone): the button is enabled by the game's own `canStart`; otherwise show
  "Нужно минимум N игрока/игроков" for that game.
- Host `write`: huge prompt, timer, chips of who has submitted. `vote`: prompt plus answer cards; 10
  answers of 80 characters must fit 1920x1080 and 1280x720 without scrolling. `reveal`: cards with
  author, voter chips and points; round winner highlighted; also no scrolling with 10 answers.
- Phone `write`: prompt, textarea (font >= 16 px, counter "12/80"), "Отправить". Enter submits; Shift+Enter
  does nothing special. The draft survives re-renders and a reload (sessionStorage keyed by room code
  and round), and is dropped after submit. After submit show the sent text and "Ждём остальных…".
  If time runs out the draft is not sent automatically; show "Не успели".
- Phone `vote`: tappable cards (>= 56 px), own answer visible but disabled with "Ваш ответ", counter
  "Выбрано 1 из 2", "Проголосовать". Scrolling is fine, but the button stays reachable (sticky).
  With 1 vote, tapping another card moves the choice.
- Phone `reveal`: own answer, votes, points, place. Everything works at 320 px width.
- Text is rendered as text only, long words wrap, emoji work.

## Acceptance
- typecheck, build and all tests pass; the full test run stays under 30 s.
- New unit tests: early end of both phases, scoring incl. bonus, ties and double last round, own vote
  rejected, too many or duplicate votes rejected, 0/1/2/5 answers, text limits, secrecy of every view
  in `write` and `vote` (search the serialized view for others' texts, author names next to answers and
  player ids), pause/resume, disconnects mid-phase, content schema.
- Integration: a full funny game over sockets reaches `final`; after returning to the lobby a quiz can
  be started in the same room; reconnect during `write` and `vote` restores the player's own state.
