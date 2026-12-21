# Game 3: "Рисовалка" (id `draw`)

Read docs/SPEC.md and docs/SPEC-funny.md first; their architecture, protocol, UI and pause/reconnect rules apply.

## Rules
- Min 3 connected players. Everybody draws their own secret word at the same time, then the group guesses
  the drawings one by one.
- Phases: `draw` (75 s) -> for each drawing, in shuffled order: `guess` (30 s) -> `reveal` (6 s) -> `final`.
- `draw`: one word per player. Before drawing anything a player may swap the word once. "Готово" marks the
  player as finished (can be undone by drawing again). Ends early when every connected player is finished.
  Whatever is drawn when time runs out counts. Empty drawings are skipped; if there are none, go straight
  to `final`.
- `guess`: everyone except the artist types guesses, unlimited wrong ones up to 30 per drawing and at most
  one per 400 ms. Ends early when every connected non-artist has guessed right.
- Scores: guesser = 200 + round(300 * remaining / duration); artist = 100 per correct guesser. The artist gets
  nothing if nobody guessed. Ties share a place.
- Disconnected artists' drawings are still played.
- Words do not repeat within a room until the pool is exhausted (reserve one word and one spare each).

## Matching guesses
- Normalise: lower case, ё -> е, drop everything except letters and digits. Max 40 characters raw.
- Correct: equals the word or an alias, or Levenshtein distance 1 from the word when it has 5+ letters,
  unless the guess equals another word of the bank or its alias.
- Close: not correct, 5+ letters, distance 2 from the word, or one contains the other with 4+ letters. The guesser
  alone sees "Почти!"; the host feed shows only that the player is close, never the text.

## Drawing data
- Coordinates are integers 0-1000 on a square. Stroke: `{c: colour index 0-6, w: width index 0-2,
  p: [x0,y0,x1,y1,...]}`, 1-200 points. White (index 6) is the eraser. Per drawing: at most 200 strokes and
  6000 points. Client drops points closer than ~4 units and splits longer strokes.
- Input payloads: `{type:'op', seq, op: {kind:'stroke', stroke} | {kind:'undo'} | {kind:'clear'}}`,
  `{type:'done', done: boolean}`, `{type:'swap'}`, `{type:'guess', text}`.
- `seq` starts at 1 and grows by 1 per player per game. `seq <= last` is acknowledged and ignored (retry), a gap is
  `bad_input`. The client sends ops one at a time from a queue, applies them locally at once, and resends
  after a reconnect. After a page reload it starts from the strokes and `lastSeq` in its view.
- Accepting an op must NOT rebroadcast the room (too much traffic); done, swap and guesses do.
- New error codes with Russian text where existing ones do not fit: `drawing_too_big`, `too_fast`.

## Secrecy
- `draw`: each player sees only their own word and strokes; the host sees only who is finished.
- `guess`: no view contains the word, its id or its aliases except the artist's own; everyone sees the pattern
  (letters as "_", spaces and hyphens kept). The artist's name is shown. Only the host view carries the
  drawing. Correct guesses never appear as text anywhere.
- `reveal`: word, who guessed it and points gained.

## UI
- One shared SVG component renders strokes (round caps and joins, viewBox 0 0 1000 1000) for host and phone.
- Phone `draw`: word on top, timer, square canvas as large as fits, 6 colours + eraser, 3 widths, undo, clear,
  done, swap. Everything fits 320x568 without scrolling; tool targets >= 40 px, "Готово" >= 48 px.
  Pointer events with capture, single pointer only, `touch-action: none`, no text selection, page scroll or
  zoom while drawing. A tap makes a dot. Ending the phase commits the stroke in progress if possible.
- Host `draw`: "Рисуем!", timer, chips of finished players.
- Host `guess`: big drawing on the left; on the right artist, pattern, timer, who guessed, and the latest
  wrong guesses with names. No scrolling at 1280x720 with 10 players.
- Phone `guess`: input (font >= 16 px, keeps focus after a wrong guess, Enter sends), pattern, last result
  ("Мимо", "Почти!", "Угадали! +N"). Artist sees their word and "Молчите и наблюдайте".
- `reveal` on host: drawing, word, guessers with points, artist's points; if nobody: "Никто не угадал".
- `final`: shared standings. If there were no drawings, say so.

## Content and code
- `server/content/draw.ru.json` is already written, do not edit: `{id, word, aliases?}`. Schema-check at
  startup; ids and normalised words unique.
- `server/games/draw.ts`, reusing `shared.ts`. Durations injectable through `createApp`.

## Acceptance
- typecheck, build and all tests pass, full test run under 30 s, existing assertions unchanged.
- Unit tests: matching (ё, case, hyphens, typos, short words, another bank word, close), scoring, early ends,
  swap rules, op queue (duplicate, gap, undo, clear, limits), empty drawings, no drawings at all, rate and
  count limits, pause/resume, disconnects, no broadcast on ops, secrecy of every view in `draw` and `guess`.
- Integration: a full game over sockets with 3 players reaches `final`; reconnect mid-draw restores strokes
  and `lastSeq`; malformed payloads survive; a maximum-size stroke fits the socket payload limit.
