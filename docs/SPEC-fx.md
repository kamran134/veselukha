# Sounds and animations on the shared screen

Scope: host screen only (`client/src/host/*`, `client/src/styles.css`, new `client/src/host/fx.ts`).
No server or protocol changes, no phone changes, no new npm dependencies, no audio files
(every sound is synthesised with the Web Audio API, so there is nothing to license or download).

## Sounds

### Engine (`client/src/host/fx.ts`)
- One lazily created `AudioContext` and a master `GainNode` (volume 0.5).
- `play(name: SoundName)` builds short oscillator/noise graphs per sound and never throws
  (no context, suspended context or old browser: do nothing). Every sound is under 1.2 s, except
  `fanfare` (under 2.5 s). Use envelopes (attack ≥ 5 ms, exponential release) so nothing clicks.
- Sound names and character:
  | name | when | character |
  |---|---|---|
  | `join` | a new player appears in the lobby | bright two-note "blip" up |
  | `start` | a game starts (lobby to any game view) | short rising 3-note arpeggio |
  | `round` | a new question / prompt / drawing appears | soft "whoosh" (filtered noise sweep) + chime |
  | `tick` | each whole second of the last 5 s of a timed phase | short woodblock-like click; the last one higher |
  | `submit` | someone answered / submitted / voted / pressed done (count of those ids grows) | quiet pop, max one per 120 ms |
  | `reveal` | quiz reveal, funny reveal, draw reveal | drum-roll-ish noise burst into a major chord |
  | `close` | draw: a new "close" entry in the feed | two quick wobbly notes |
  | `correct` | draw: the `guessed` list grows | happy ding |
  | `scores` | scoreboard phase | soft ascending glissando |
  | `fanfare` | final phase with winners | short fanfare melody, then a sparkle |
- Mute: a toggle stored in `localStorage` key `veselukha.sound` (`"off"` = muted, default on).
- Autoplay: browsers keep the context suspended until a user gesture on the page. Resume it on the
  first `pointerdown`/`keydown` anywhere (listener added once, removed after success).

### Sound button
- A round button fixed in the bottom-right corner of every host view (lobby and games), above the
  decorative background, under overlays: 🔊 when on, 🔇 when off; `aria-label` "Звук включён" /
  "Звук выключен".
- While the context is still suspended and sound is on, the button shows a pill "Включить звук"
  next to the icon and pulses gently; clicking it resumes the context (and is itself the gesture).
- It must not cover content at 1280x720 or 1024x768: size ≤ 56 px, offset 16 px from the edges.

### Detecting events: `useHostFx(state: HostState | null)` in `fx.ts`
Called once in `HostApp`. Keeps the previous state in a ref and compares on each new state:
- Lobby (no `state.game`): ids in `state.players` not present before → `join` (once per render
  batch, not per player). Do not play on the very first state received (page load / reload).
- `state.game` appears or its `game` changes → `start`.
- Phase/round change, keyed by `game.game + game.phase + (index or round field)`:
  new question/prompt/drawing → `round`; reveal phases → `reveal`; `scoreboard` → `scores`;
  `final` → `fanfare` (draw `noDrawings` final: `scores` instead).
- Countdown: for phases with `remainingMs`/`durationMs` that are timed (quiz `question`, funny
  `write`/`vote`, draw `draw`/`guess`), a timer in the hook plays `tick` when the locally computed
  remaining time crosses 5, 4, 3, 2, 1 s (same local countdown as `useRemaining`). Cancel on phase
  change. Never tick if the phase ends early.
- Growth of `answered` / `submitted` / `voted` / `finished` → `submit`.
- Draw guess phase: growth of `guessed` → `correct`; new feed entry with `close: true` → `close`.
- Reload or reconnect mid-game: the first state after mount sets the baseline and plays nothing.
- Never play anything twice for the same event when the server re-sends an identical state.

## Animations (CSS, `transform`/`opacity` only, no layout-shifting animations)
- New chip in the lobby and in "answered/guessed" lists: pop-in (scale 0.6 → 1.08 → 1, 300 ms).
  React mounts new chips with stable keys, so an animation on `.chip` mount is enough; chips that
  already existed must not re-animate on every state (keys are player ids — keep it that way).
- Question / prompt / drawing change: the main text slides up and fades in (400 ms). Use a `key`
  on the heading tied to the round index so it remounts.
- Quiz reveal: the correct option does a pulse (scale 1 → 1.04 → 1, twice); wrong ones fade to the
  existing dimmed style with a 250 ms transition.
- Funny reveal and draw reveal rows: staggered appear, 90 ms apart (CSS `animation-delay` via an
  inline `--i` index variable), top answer gets a short wiggle on the crown.
- Standings: rows slide in staggered (60 ms apart); bar fills grow from 0 to their width (700 ms);
  the score number counts up from 0 over 700 ms (small `CountUp` component, rAF-based, shows the
  final value immediately under reduced motion).
- Timer: in the last 5 s the bar fill turns coral and the seconds number pulses once per second.
- Final screen: confetti — 80 absolutely positioned pieces in a fixed, `pointer-events: none`
  layer, player colours plus the palette, falling and rotating for ~3.5 s, then removed from the
  DOM. Winner headline bounces in.
- `prefers-reduced-motion: reduce`: the existing global rule already shortens animations; also do
  not render confetti and do not count up. Sounds are unaffected (the mute button covers them).

## Must not change
- Anything under `server/`, `shared/`, `tests/` except new client-side unit tests if added.
- Phone views (`client/src/player/*`) and phone styles.
- Layout sizes: with 10 players nothing may overflow at 1280x720 or 1024x768 (no scrollbars on
  the host screen during games), the same as now.

## Acceptance
- `npm run typecheck`, `npm test` (127 passing now) and `npm run build` pass.
- Page load, host reload mid-game: no sound until a new event happens.
- Muted state survives a reload.
- No console errors when the AudioContext is unavailable or suspended.
