import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { GameHostView, HostState, TopFxKind } from '../../../shared/protocol';

/* ---------------------------------------------------------------------------
 * Sound engine: every sound is synthesised with the Web Audio API.
 * ------------------------------------------------------------------------- */

export type SoundName =
  | 'join'
  | 'start'
  | 'round'
  | 'tick'
  | 'tickLast'
  | 'submit'
  | 'reveal'
  | 'close'
  | 'correct'
  | 'scores'
  | 'fanfare'
  | 'wrong'
  | 'buzz'
  | 'repeat';

const STORAGE_KEY = 'veselukha.sound';
const MASTER_VOLUME = 0.5;
const SUBMIT_MIN_GAP_MS = 120;

type Ctor = typeof AudioContext;

function audioCtor(): Ctor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let mutedCache: boolean | null = null;
let lastSubmitAt = 0;

function getCtx(): AudioContext | null {
  if (ctx) return ctx;
  const C = audioCtor();
  if (!C) return null;
  try {
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = MASTER_VOLUME;
    master.connect(ctx.destination);
    ctx.addEventListener?.('statechange', emit);
  } catch {
    ctx = null;
    master = null;
  }
  return ctx;
}

/* ---- tiny external store for the button (muted / waiting for a gesture) ---- */

interface Snap {
  muted: boolean;
  suspended: boolean;
}
let snap: Snap = { muted: false, suspended: false };
const listeners = new Set<() => void>();

export function isMuted(): boolean {
  if (mutedCache === null) {
    try {
      mutedCache = localStorage.getItem(STORAGE_KEY) === 'off';
    } catch {
      mutedCache = false;
    }
  }
  return mutedCache;
}

function compute(): Snap {
  const muted = isMuted();
  const suspended = audioCtor() !== null && (!ctx || ctx.state !== 'running');
  if (muted !== snap.muted || suspended !== snap.suspended) snap = { muted, suspended };
  return snap;
}

function emit() {
  compute();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useSoundUi(): Snap {
  return useSyncExternalStore(subscribe, compute, compute);
}

export function setMuted(muted: boolean) {
  mutedCache = muted;
  try {
    localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on');
  } catch {
    /* storage unavailable: keep the in-memory value */
  }
  emit();
}

/** Starts the context; must be called from a user gesture to succeed. */
export function resumeAudio() {
  const c = getCtx();
  if (!c) return;
  if (c.state === 'running') return emit();
  c.resume().then(emit, emit);
}

let unlockInstalled = false;

/** Resumes the context on the first pointerdown/keydown, then removes the listeners. */
export function installUnlock() {
  if (unlockInstalled || typeof window === 'undefined') return;
  unlockInstalled = true;
  const handler = () => {
    const c = getCtx();
    if (!c) return remove();
    c.resume().then(
      () => {
        emit();
        if (c.state === 'running') remove();
      },
      () => undefined,
    );
  };
  const remove = () => {
    window.removeEventListener('pointerdown', handler, true);
    window.removeEventListener('keydown', handler, true);
  };
  window.addEventListener('pointerdown', handler, true);
  window.addEventListener('keydown', handler, true);
}

/* ---- synthesis helpers ---- */

function env(c: AudioContext, t: number, dur: number, peak: number): GainNode {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(master!);
  return g;
}

function tone(c: AudioContext, t: number, freq: number, dur: number, opts: { type?: OscillatorType; peak?: number; endFreq?: number; vibrato?: number } = {}) {
  const o = c.createOscillator();
  o.type = opts.type ?? 'sine';
  o.frequency.setValueAtTime(freq, t);
  if (opts.endFreq) o.frequency.exponentialRampToValueAtTime(opts.endFreq, t + dur);
  if (opts.vibrato) {
    const lfo = c.createOscillator();
    const depth = c.createGain();
    lfo.frequency.value = opts.vibrato;
    depth.gain.value = freq * 0.06;
    lfo.connect(depth).connect(o.frequency);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
  }
  o.connect(env(c, t, dur, opts.peak ?? 0.3));
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise(c: AudioContext, t: number, dur: number, filter: { type: BiquadFilterType; from: number; to: number; q?: number }, peak: number, rollHz = 0) {
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = c.createBiquadFilter();
  f.type = filter.type;
  f.Q.value = filter.q ?? 1;
  f.frequency.setValueAtTime(filter.from, t);
  f.frequency.exponentialRampToValueAtTime(filter.to, t + dur);
  const g = env(c, t, dur, peak);
  if (rollHz > 0) {
    // Amplitude flutter turns the noise into a drum-roll-ish rattle.
    const mod = c.createGain();
    mod.gain.value = 0.5;
    const lfo = c.createOscillator();
    lfo.type = 'square';
    lfo.frequency.value = rollHz;
    const depth = c.createGain();
    depth.gain.value = 0.5;
    lfo.connect(depth).connect(mod.gain);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
    src.connect(f).connect(mod).connect(g);
  } else {
    src.connect(f).connect(g);
  }
  src.start(t);
  src.stop(t + dur + 0.05);
}

/** How long the `wrong` sound lasts; a sound that follows it waits this long. */
export const WRONG_MS = 900;

/** A held, detuned low pair with a short falling end. */
function buzzer(c: AudioContext, t: number) {
  const end = t + WRONG_MS / 1000;
  for (const freq of [110, 117]) {
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.setValueAtTime(freq, end - 0.2);
    o.frequency.exponentialRampToValueAtTime(freq * 0.7, end);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.42, t + 0.01);
    g.gain.setValueAtTime(0.42, end - 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    g.connect(master!);
    o.connect(g);
    o.start(t);
    o.stop(end + 0.05);
  }
}

const N = { C4: 261.6, E4: 329.6, G4: 392, C5: 523.3, E5: 659.3, G5: 784, C6: 1046.5, E6: 1318.5 };

const SOUNDS: Record<SoundName, (c: AudioContext, t: number) => void> = {
  join: (c, t) => {
    tone(c, t, N.C6, 0.16, { type: 'triangle', peak: 0.28 });
    tone(c, t + 0.09, N.E6, 0.22, { type: 'triangle', peak: 0.28 });
  },
  start: (c, t) => {
    tone(c, t, N.C5, 0.18, { type: 'triangle' });
    tone(c, t + 0.12, N.E5, 0.18, { type: 'triangle' });
    tone(c, t + 0.24, N.G5, 0.4, { type: 'triangle' });
  },
  round: (c, t) => {
    noise(c, t, 0.4, { type: 'bandpass', from: 300, to: 2600, q: 1.2 }, 0.22);
    tone(c, t + 0.22, 880, 0.55, { peak: 0.2 });
    tone(c, t + 0.22, 1760, 0.4, { peak: 0.08 });
  },
  tick: (c, t) => tone(c, t, 820, 0.06, { type: 'square', peak: 0.12, endFreq: 600 }),
  tickLast: (c, t) => tone(c, t, 1240, 0.1, { type: 'square', peak: 0.15, endFreq: 900 }),
  submit: (c, t) => tone(c, t, 520, 0.09, { peak: 0.14, endFreq: 880 }),
  reveal: (c, t) => {
    noise(c, t, 0.65, { type: 'highpass', from: 1500, to: 3000 }, 0.2, 22);
    [N.C4, N.E4, N.G4, N.C5].forEach((f) => tone(c, t + 0.65, f, 0.5, { type: 'triangle', peak: 0.16 }));
  },
  close: (c, t) => {
    tone(c, t, 520, 0.16, { type: 'triangle', peak: 0.22, vibrato: 14 });
    tone(c, t + 0.17, 440, 0.2, { type: 'triangle', peak: 0.22, vibrato: 14 });
  },
  correct: (c, t) => {
    tone(c, t, 1568, 0.45, { peak: 0.25 });
    tone(c, t, 2093, 0.3, { peak: 0.1 });
  },
  scores: (c, t) => tone(c, t, 300, 0.7, { type: 'triangle', peak: 0.22, endFreq: 1000 }),
  wrong: buzzer,
  buzz: (c, t) => {
    tone(c, t, 1760, 0.28, { type: 'triangle', peak: 0.35 });
    tone(c, t, 2637, 0.2, { peak: 0.18 });
  },
  repeat: (c, t) => {
    tone(c, t, 220, 0.11, { type: 'square', peak: 0.18 });
    tone(c, t + 0.17, 220, 0.11, { type: 'square', peak: 0.18 });
  },
  fanfare: (c, t) => {
    const melody: [number, number, number][] = [
      [N.G4, 0, 0.15],
      [N.C5, 0.18, 0.15],
      [N.E5, 0.36, 0.15],
      [N.G5, 0.54, 0.38],
      [N.E5, 0.98, 0.12],
      [N.G5, 1.12, 0.12],
      [N.C6, 1.26, 0.6],
    ];
    for (const [f, off, d] of melody) {
      tone(c, t + off, f, d, { type: 'square', peak: 0.1 });
      tone(c, t + off, f, d, { type: 'triangle', peak: 0.18 });
    }
    for (let i = 0; i < 8; i++) tone(c, t + 1.9 + i * 0.05, 2000 + ((i * 397) % 1600), 0.18, { peak: 0.07 });
  },
};

/** Plays a sound, optionally later; never throws and does nothing when muted, unsupported or not yet unlocked. */
export function play(name: SoundName, delayMs = 0) {
  try {
    if (isMuted()) return;
    if (name === 'submit') {
      const now = performance.now();
      if (now - lastSubmitAt < SUBMIT_MIN_GAP_MS) return;
      lastSubmitAt = now;
    }
    const c = getCtx();
    if (!c || !master || c.state !== 'running') return;
    SOUNDS[name](c, c.currentTime + 0.01 + delayMs / 1000);
  } catch {
    /* audio is decoration: ignore failures */
  }
}

/* ---------------------------------------------------------------------------
 * Event detection (pure, unit-tested)
 * ------------------------------------------------------------------------- */

export function phaseKey(g: GameHostView): string {
  return `${g.game}:${g.phase}:${g.index}`;
}

export function isTimed(g: GameHostView): boolean {
  switch (g.game) {
    case 'quiz':
      return g.phase === 'question';
    case 'funny':
      return g.phase === 'write' || g.phase === 'vote';
    case 'draw':
      return g.phase === 'draw' || g.phase === 'guess';
    case 'who':
      return g.phase === 'vote';
    case 'lie':
      return g.phase === 'write' || g.phase === 'vote';
    case 'spy':
      return g.phase === 'clue1' || g.phase === 'clue2' || g.phase === 'vote' || g.phase === 'guess';
    case 'chain':
      return g.phase === 'write' || g.phase === 'draw';
    case 'top':
      return g.phase === 'confer' || g.phase === 'run1' || g.phase === 'run2';
  }
}

function phaseSound(g: GameHostView): SoundName | null {
  switch (g.phase) {
    case 'question':
    case 'write':
    case 'vote':
    case 'clue1':
    case 'clue2':
      return 'round';
    case 'guess':
    case 'show':
      return 'round';
    case 'draw':
      // The drawing game only enters it at its start, which has its own sound.
      return g.game === 'chain' ? 'round' : null;
    case 'reveal':
      return 'reveal';
    case 'scoreboard':
      return 'scores';
    case 'final':
      return (g.game === 'draw' && g.noDrawings) || (g.game === 'chain' && g.nothing) ? 'scores' : 'fanfare';
    default:
      return null;
  }
}

/** Number of players who have acted in the current phase (answered, submitted, voted, pressed done). */
function actedCount(g: GameHostView): number {
  switch (g.game) {
    case 'quiz':
      return g.phase === 'question' ? g.answered.length : 0;
    case 'funny':
      return g.phase === 'write' ? g.submitted.length : g.phase === 'vote' ? g.voted.length : 0;
    case 'draw':
      return g.phase === 'draw' ? g.finished.length : 0;
    case 'who':
      return g.phase === 'vote' ? g.voted.length : 0;
    case 'lie':
      return g.phase === 'write' ? g.submitted.length : g.phase === 'vote' ? g.voted.length : 0;
    case 'spy':
      return g.phase === 'clue1' || g.phase === 'clue2' ? g.submitted.length : g.phase === 'vote' ? g.voted.length : 0;
    case 'chain':
      return g.phase === 'write' || g.phase === 'draw' ? g.ready.length : 0;
    case 'top':
      return 0;
  }
}

/** The popular answers game is driven by a person: its sounds come from the server's events only. */
const TOP_SOUNDS: Record<TopFxKind, SoundName> = {
  round: 'round',
  question: 'submit',
  buzz: 'buzz',
  open: 'correct',
  miss: 'wrong',
  bank: 'scores',
  repeat: 'repeat',
  picked: 'submit',
  reveal: 'reveal',
  final: 'fanfare',
};

type FeedEntry = { playerId: string; text: string | null; close: boolean };

function sameEntry(a: FeedEntry, b: FeedEntry) {
  return a.playerId === b.playerId && a.text === b.text && a.close === b.close;
}

/** Entries of `next` that are not in `prev` (the feed is append-only but capped, so find the overlap). */
function newFeedEntries(prev: FeedEntry[], next: FeedEntry[]): FeedEntry[] {
  for (let k = 0; k <= prev.length; k++) {
    const tail = prev.slice(k);
    if (tail.length <= next.length && tail.every((e, i) => sameEntry(e, next[i]!))) return next.slice(tail.length);
  }
  return next;
}

/**
 * Sounds to play when `next` replaces `prev`. `prev === null` is the baseline (page load or reconnect):
 * nothing plays. An identical state produces nothing, because every rule compares against `prev`.
 */
export function detectSounds(prev: HostState | null, next: HostState): SoundName[] {
  if (!prev) return [];
  const g = next.game;
  const pg = prev.game;
  if (!g) {
    if (pg) return [];
    const known = new Set(prev.players.map((p) => p.id));
    return next.players.some((p) => !known.has(p.id)) ? ['join'] : [];
  }
  if (!pg || pg.game !== g.game) return ['start'];
  if (g.game === 'top' && pg.game === 'top') return g.fx.n > pg.fx.n ? g.fx.kinds.map((k) => TOP_SOUNDS[k]) : [];
  if (phaseKey(pg) !== phaseKey(g)) {
    const s = phaseSound(g);
    return s ? [s] : [];
  }

  const out: SoundName[] = [];
  if (actedCount(g) > actedCount(pg)) out.push('submit');
  if (g.game === 'draw' && pg.game === 'draw' && g.phase === 'guess') {
    if (g.guessed.length > pg.guessed.length) out.push('correct');
    if (newFeedEntries(pg.feed, g.feed).some((e) => e.close)) out.push('close');
  }
  if (g.game === 'chain' && pg.game === 'chain' && (g.chain?.entries.length ?? 0) > (pg.chain?.entries.length ?? 0)) out.push('submit');
  return out;
}

/** Delays (ms from now) at which the last five whole seconds are crossed; `last` marks the final tick. */
export function tickSchedule(remainingMs: number): { delay: number; last: boolean }[] {
  const out: { delay: number; last: boolean }[] = [];
  for (let s = 5; s >= 1; s--) {
    const delay = remainingMs - s * 1000;
    if (delay >= 0) out.push({ delay, last: s === 1 });
  }
  return out;
}

/** Plays sounds for host state transitions. Call once in HostApp. */
export function useHostFx(state: HostState | null) {
  const prev = useRef<HostState | null>(null);
  const key = useRef<string | null>(null);
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  useEffect(() => {
    installUnlock();
    return () => {
      clear();
      key.current = null;
    };
  }, []);

  useEffect(() => {
    if (!state) return;
    const sounds = detectSounds(prev.current, state);
    sounds.forEach((s, i) => play(s, sounds[i - 1] === 'wrong' ? WRONG_MS : 0));
    prev.current = state;

    const g = state.game;
    const k = g ? phaseKey(g) : null;
    if (k === key.current) return;
    key.current = k;
    clear();
    if (g && isTimed(g)) {
      for (const { delay, last } of tickSchedule(g.remainingMs)) {
        timers.current.push(window.setTimeout(() => play(last ? 'tickLast' : 'tick'), delay));
      }
    }
  }, [state]);
}
