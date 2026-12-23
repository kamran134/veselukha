# `top`: two teams guess the most popular answers, led by a live host

Read docs/SPEC.md, SPEC-i18n.md, SPEC-content.md and SPEC-fx.md first; their rules apply unless this file says otherwise.
Title: "Первое, что в голову" / "Ağla ilk gələn". Rules follow the Russian TV show "Сто к одному" (checked against
ru.wikipedia.org, "Сто к одному"); the name, sounds, look and questions are our own.

The numbers next to the answers are our own estimate. No text may claim that people were surveyed.

## Roles
- One player is the MC ("ведущий"): sees the question and all answers with points on the phone, judges what people
  say aloud and drives the game. The MC does not play and gets no score or history entry.
- Everybody else is in team 0 ("Команда А", coral) or team 1 ("Команда Б", teal). Answers are only spoken: nothing is
  typed and no text is compared.
- Min 5 connected players (MC + 2 + 2), max 10. All items of one game: 3 + 1 + 5 = 9 questions of 6 answers.

## Secrecy
Unopened answers and their points go to the MC's view only (`mc` field), never to the shared screen or another
phone. The question is not on the screen until the MC shows it. In the big game nothing about the questions, or about
the first player's answers, is sent to anyone but the MC until the MC reveals it. Tests search the serialized views.

## Phases
There is no timer except in `confer`, `run1` and `run2`; the MC moves the game with `next`.

1. `setup`: MC = the room's VIP, teams = everybody else shuffled and split evenly. The MC's phone can move a player to the
   other team, shuffle again, hand the MC role to somebody else (they swap seats), and start. Each team needs 2 players.
2. Rounds 1-3 (`simple` x1, `double` x2, `triple` x3):
   - `faceoff`: one player of each team (round r uses player r of each team, in order, wrapping). The screen names them.
     The MC reads the question and presses "show question" (`next`): the question appears and the two phones get a big
     button. The first press answers. The MC can also give the word by hand (`buzzFor`) if a phone fails.
     The MC opens a line or presses "no such answer". The top line wins control at once. Otherwise the other
     player answers, and the better line wins; a line beats no line. Both missed: the next pair, same question, buttons
     live at once. Misses here make the error sound but are not strikes. Opened lines go to the bank.
   - `play`: the team in control answers in turn (the screen shows whose turn it is, advisory, starting after the
     face-off player). Line: points x multiplier to the bank. Miss: error sound and a strike. All six open: the
     team takes the bank. Three strikes: `steal`.
   - `steal`: the other team confers and gives one answer. On the board: its points join the bank and they take it
     all. Not on the board: the first team takes the bank.
   - `roundEnd`: who took how much; the remaining lines are shown dimmed.
3. Round 4 `reverse`: the least popular answer is the best. Lines are worth 15, 30, 60, 120, 180, 240 from the top.
   `ready` (rules on the screen) -> `confer` (20 s, the question on the screen) -> `reverse`: the team with fewer points
   answers first (equal: by lot), then the other; one answer each, the second must differ. Points go straight to the
   team. Then `roundEnd`.
4. Round 5 `big`: the team with more points (equal: by lot, and the screen says so) sends two players.
   - `bigPick`: the MC picks the first and the second player. The second one goes out of earshot.
   - `run1` (30 s): five questions. The MC reads them and taps the matching answer or "not on the list"; can skip and
     come back. Ends by the timer, by `next`, or when all five are answered.
   - `check1`: the MC can still correct any of the five. `show1`: the screen shows questions, answers, points.
   - `run2` (40 s): the screen hides the first player's answers and shows only the sum. The same questions; an answer the
     first player gave makes the "repeat" sound and is not taken, so the player names another one.
   - `check2`, then `show2` with both columns. 200 points in total win the main prize; reached already in `show1`, the
     second run is skipped. Big-game points are added to the team's score either way.
   - The show uses 20 s and 30 s; we give 10 s more, because the MC has to find each answer on a phone.
5. `final`: winner, both teams, result of the big game, confetti.

## MC controls
- Every MC action carries `rev`, the state revision the phone was showing; an outdated one is refused with
  `wrong_phase`, so a double tap cannot count twice. `pick` is exempt: it names its question and may be repeated.
- `undo` takes back the last action, up to 30 steps, including a player's press of the button. It cannot cross the start or
  the end of a timed phase, or a change of the MC.
- `finish` ends the game at once with the current scores (the phone asks for confirmation).
- If the MC is disconnected (after the usual grace time), any other connected player can take over with `takeMc`: they
  swap seats, so the old MC gets their place in the team. The two players of a running big game may do so only if nobody
  else is connected.

## Events
Host sounds come from `fx: {n, kinds}` (one action may have two, such as `miss` and `bank`): `n` grows with every event and is not rolled back by `undo`, so an undo is silent.
Kinds: `round`, `question`, `buzz`, `open`, `miss`, `bank`, `repeat`, `picked`, `reveal`, `final`.

## Scores
Every member of a team gets the team's score.

## Content
`server/content/top.{ru,az}.json`: `{id, question, answers: [{text, points} x 6]}`, points strictly falling, 1-99, sum at most
100. Text of an answer: at most 30 characters, question at most 120. Admin minimum 9 items.
Host's own content, one per line: `question | answer | answer | answer | answer | answer | answer`, the most popular
first; points are set to 34, 24, 16, 11, 7, 4. Minimum for "only mine": 9.
The Azerbaijani list is written for local players, not translated.
