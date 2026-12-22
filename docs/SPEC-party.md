# Four party games: `who`, `lie`, `spy`, `chain`

Read docs/SPEC.md, SPEC-funny.md, SPEC-draw.md, SPEC-i18n.md and SPEC-content.md first: their rules on architecture,
secrecy, pause/reconnect, limits, layout and accessibility apply unchanged. This file holds only what is new.
Titles: `who` "Кто из нас?" / "Hansımız?", `lie` "Правдоподобная ложь" / "Ağ yalan", `spy` "Самозванец" / "Casus",
`chain` "Испорченный телефон" / "Xarab telefon".

Common to all four
- Min 3 connected players, max 10. A phase ends early once every connected player who can act has acted.
- Phases that need the host's timer are "timed" for ticks and sounds in `client/src/host/fx.ts`.
- Durations and round counts are injectable through `createApp`, defaults in `DEFAULT_<GAME>_TIMING`.
- No view may carry a secret of the current phase, not even through ordering, ids or counts. Tests search the
  serialized views.
- Final: standings, confetti, record badges, "to lobby", as in `FunnyHost`. Scores go to history and records.
- Players present at the start take part; disconnected ones keep their score.

## 1. `who`: vote for one of the players
- 10 rounds: `vote` (20 s) -> `reveal` (7 s) -> next; after round 5 a `scoreboard` (5 s); the last goes to `final`.
- Everybody sees the same prompt ("Кто первым сбежит при зомби-апокалипсисе?") and votes for one player, themselves
  included. One vote, no changes. All players of the game are candidates, also disconnected ones.
- Result: the players with the most votes, if that is at least 2 votes, are the "chosen" (ties: all of them).
  Everyone who voted for a chosen player gets 100. If at least 3 votes were cast and all went to one player, each
  voter gets 200 instead. No player with 2 votes: nobody is chosen, no points ("мнения разделились").
  No votes at all: a separate "никто не проголосовал" text.
- The chosen player gets no points for being chosen, so voting for yourself is not a strategy.
- `final` also has `titles`: for each player who was ever chosen, the prompt where they got the most votes (first such
  round on a tie) and that number of votes. Shown on the host next to the standings, and one's own on the phone.
- During `vote`: the host sees who has voted; a player sees only their own vote.
- `reveal`: per player the voters, sorted by votes; players with no votes are omitted.
- Input `{type:'vote', playerId}`.
- Host `reveal`: big card(s) of the chosen with voter chips; the others smaller. 10 players fit without scrolling.

## 2. `lie`: find the true answer among invented ones
- 5 rounds: `write` (60 s) -> `vote` (30 s) -> `reveal` (14 s) -> `scoreboard` (5 s) -> next; last round x2, straight
  to `final`.
- Item: `{id, text, answer, aliases?, decoys}`; `text` is a true statement with one gap written as `___`; `decoys` are 3
  ready false answers.
- `write`: a false answer, 1-60 characters. A text equal to the truth is refused with the new error `is_truth`
  ("Это правда! Придумайте ложь."). Equal means: same `normalizeGuess` as the answer or an alias, or, when the
  truth's key has at least 5 characters and contains no digits, Levenshtein distance 1. A normal lie locks at once, so
  this cannot be used to probe.
- All shown texts go through `tidyLie(text, lang)`: whitespace collapsed, trailing `.`, `!`, `…`, `,`, `;` and wrapping
  quotes dropped, first letter upper-case (locale aware: `i` -> `İ` in Azerbaijani). The truth and decoys too, so that
  typing style does not give anything away. A lie that is empty after this is `bad_input`.
- Options for `vote`: truth + lies (lies with an equal `normalizeGuess` are one option with several authors) + as many
  decoys as needed to have at least 4 options; a decoy equal to a lie is skipped. Shuffled; ids are the indexes.
- One vote per player, never for an option they wrote (`own_answer`). Players who wrote nothing may vote.
- Points (x2 in the last round): 200 for picking the truth; each author of a lie gets 100 per player who picked it.
- `write`/`vote` views never tell which option is true, who wrote what, or which is a decoy. A player's view marks only
  their own option (`mine`).
- `reveal`: options with authors, voters, `kind: 'truth' | 'lie' | 'decoy'` and points; lies and decoys first, fewest
  votes first, the truth last. The host shows them one after another (CSS delay about 1.1 s each, truth last with a
  bigger entrance); options without votes are dimmed. Decoys are signed "придумала игра".
- Phone reveal: whether the player found the truth, how many they fooled, points.

## 3. `spy`: one player does not know the word
- Rounds: `min(5, players at the start)`. Item: `{id, category, words}` with at least 6 words. A round takes an unused
  category and a random word of it.
- The impostor is picked at random among connected players each round, weight 1 for someone who has not been one in this
  game, 0.35 otherwise. Never by elimination: with 3 players the last round must stay uncertain.
- Phases: `clue1` (45 s) -> `clue2` (45 s) -> `vote` (60 s) -> `guess` (25 s, only when caught) -> `reveal` (10 s) ->
  `scoreboard` (5 s) -> next; last round goes from `reveal` to `final`.
- Everybody sees the category. Everybody but the impostor sees the word; the impostor's phone says so clearly.
- `clue1`/`clue2`: each player types one hint, 1-30 characters, about the word. Hints of a phase become visible to all,
  with names, only when the phase ends. In `clue2` the hints of `clue1` are on the host and on the phones.
  A hint that contains the word (`normalizeGuess`, word key of 3+ characters) is refused with the new error
  `clue_is_word`, only for players who know the word: refusing it to the impostor would reveal it.
- `vote`: all hints on the screen, people discuss aloud, each picks one other player on the phone. One vote, no
  changes, not oneself (new error `not_yourself`).
- The impostor is caught when they alone have the most votes. A tie or no votes: escaped.
- `guess`: the impostor is named to all. Their phone and the host show up to 8 words of the category (the right one
  among them, shuffled); they pick one. Not in time: wrong. Input `{type:'guess', index}`.
- Points: +100 to each player who voted for the impostor, always. Caught and wrong: +100 more to every non-impostor who
  was a player at the start. Caught but guessed: impostor +200. Escaped: impostor +300.
- `reveal`: word, impostor, votes, outcome `'caught' | 'guessed' | 'escaped'`, points.
- Secrecy: before `guess` no host view and no other player's view says who the impostor is; before `reveal` no host view
  contains the word except as one of the `guess` options, and the impostor's view never contains it either.
  A player's own view says whether they are the impostor and nothing about others.
- The early end must not leak either: a disconnected impostor does not change any text.

## 4. `chain`: phrase -> drawing -> phrase -> ...
- Phases: `make` steps, then `show`, then `final`. Steps = `min(5, players)`: step 1 text (45 s), step 2 drawing (75 s),
  step 3 text (45 s), step 4 drawing, step 5 text. Players sit in a random circle; at step s player i works on the
  chain of player `i - (s - 1)`, so nobody meets the same chain twice.
- Step 1: the player writes a phrase, 1-60 characters; three ready ideas from the content are offered and a tap copies
  one into the field. Not in time: the first idea is used as the phrase (marked `auto`, no author credit or likes).
- Later steps show only the previous entry of that chain: a text to draw, or a drawing to describe. A missing entry is
  `missed`, and the next player gets the latest entry that is not missed: then the task may be a text to retell in
  other words, or a drawing to redraw. An empty drawing is `missed`. Strokes are saved as they are drawn, as in `draw`.
- Drawing input is the same as in `draw` (`op`, `done`, same limits); share the code, do not copy it. Text input is
  `{type:'text', text}`, one per step, no changes.
- `show`: chains one after another, in seat order; entries appear one at a time: first the phrase, text 4 s, drawing
  6 s, missed 1.5 s, and the last entry stays for 9 s. Then the next chain.
- Likes: while a chain is on the screen, each player may like up to 2 of its visible entries, not their own, not
  `auto` or `missed`, no undo. A like is 100 points to the author. The host shows the number of likes on each entry,
  never who liked. The stay of the last entry ends early once all connected players have used both likes or have nothing
  left to like. New error `no_likes_left`.
- "The phone works": when the last text of a chain that has at least one drawing has the same `normalizeGuess` as the
  first, or a Levenshtein distance of at most 20 % of its length, each author of a non-missed, non-`auto` entry gets 100,
  and the host says so with the last entry.
- Views: in `make` a player sees only the source of their own task and their own work; the host sees who is ready. In
  `show` only the host view carries strokes of shown entries, only of the current chain, and only revealed ones; phones
  get text entries and "Рисунок" labels with author names.
- If the host reloads or a phone reconnects in the middle of any step, it gets back to the same place with its work kept.
- `show` on the host: the entries of a chain side by side (up to 5), each with the author; the newest is highlighted.
  Everything fits 1280x720 without scrolling.

## Content, admin and own content
- New lists `who`, `lie`, `spy`, `chain` in `server/content/<kind>.{ru,az}.json`; `who` and `chain` are `{id, text}` like
  `funny`. All are editable in `/admin` (minimum 10, 5, 5 and 30 records) and can be extended by the host for a room.
- Host text formats, one item per line: `who`, `chain`: the text. `lie`: `text with ___ | truth | lie | lie | lie`.
  `spy`: `category: word, word, ...` (6-16 different words of up to 30 characters). Minimum for "only mine": who 5,
  lie 3, spy 3, chain 10.
- A client of this version can meet a server of the previous one during a deploy: read the new keys of `custom` and
  `records.games` as optional. A game the client does not know shows "Обновите страницу".

## Lobby and records
Seven games: the host lobby shows compact cards that fit 1280x720 and 1920x1080 with 10 players without scrolling, each
with title, one-line description, number of players needed and a start button. Records show one game at a time (tabs).
