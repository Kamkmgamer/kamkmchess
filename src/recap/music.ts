import { finalWinner } from './timeline.js';
import type { RecapTimeline } from './timeline.js';

export type MusicVoice = 'pad' | 'pluck' | 'bass' | 'stab' | 'kick' | 'snare' | 'hat' | 'crash' | 'riser' | 'tock' | 'dive';
export interface MusicNote {
  readonly start: number;
  readonly duration: number;
  readonly hz: number;
  readonly gain: number;
  readonly voice: MusicVoice;
  /** -1 is hard left, 1 hard right. */
  readonly pan: number;
}

const CHORDS = [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]] as const;
const scores = new WeakMap<RecapTimeline, readonly MusicNote[]>();
const midi = (note: number) => 440 * 2 ** ((note - 69) / 12);

/**
 * A procedural score on the recap's own beat grid: a two-bar build into the first move, then a kick, clap, hats and
 * bass groove. Every move lands with a piece knock; the moves that decide the game drop the beat for a breath, rise,
 * and hit with a crash and a stab. The soundtrack uses no external recordings.
 */
export function musicScore(timeline: RecapTimeline): readonly MusicNote[] {
  const cached = scores.get(timeline);
  if (cached) return cached;
  const notes: MusicNote[] = [];
  const total = timeline.duration;
  const beat = 60 / timeline.bpm;
  const add = (voice: MusicVoice, start: number, duration: number, hz: number, gain: number, pan = 0) => {
    if (start < 0 || start >= total || duration <= 0) return;
    notes.push({ start, duration: Math.min(duration, total - start), hz, gain, voice, pan });
  };
  const rotate = timeline.seed % CHORDS.length;
  const chordAt = (b: number) => CHORDS[(Math.floor(b / 8) + rotate) % CHORDS.length]!;
  const intro = timeline.scenes[0]!;
  const ending = timeline.scenes.at(-1)!;
  const moves = timeline.scenes.filter(scene => scene.kind === 'move');
  const grooveFrom = Math.round((intro.start + intro.duration) / beat);
  const grooveTo = Math.round(ending.start / beat);
  const keyBeats = new Set(moves.filter(scene => scene.key).map(scene => Math.round(scene.land / beat)));
  const flavour = timeline.seed % 3;

  for (let b = 0; b * beat < total; b++) {
    const at = b * beat;
    const chord = chordAt(b);
    if (b % 4 === 0) chord.forEach((note, index) => add('pad', at, beat * 4.4, midi(note), 0.05, (index - 1) * 0.45));
    const groove = b >= grooveFrom && b < grooveTo;
    if (!groove) {
      add('pluck', at, beat * 0.9, midi(chord[(b + flavour) % 3]! + 12), 0.045, b % 2 ? 0.35 : -0.35);
      continue;
    }
    const bar = b - grooveFrom;
    // The beat before a decisive move drops out, so the hit lands in the open.
    if (keyBeats.has(b + 1)) { add('pluck', at, beat * 0.9, midi(chord[2]! + 12), 0.04, 0); continue; }
    add('kick', at, 0.36, 0, 0.62);
    if (bar % 2 === 1) add('snare', at, 0.24, 0, 0.3);
    add('hat', at + beat / 2, 0.06, 0, 0.12, 0.3);
    if (bar >= 16) add('hat', at + beat * 0.75, 0.04, 0, 0.06, -0.3);
    add('bass', at + beat / 2, beat * 0.46, midi(chord[0]! - 24), 0.2);
    if (bar % 4 === 3) add('bass', at + beat * 0.75, beat * 0.22, midi(chord[0]! - 12), 0.12);
    add('pluck', at, beat * 0.45, midi(chord[(b + flavour) % 3]! + 12), 0.035, -0.4);
    add('pluck', at + beat / 2, beat * 0.45, midi(chord[(b + flavour + 1) % 3]! + 24), 0.025, 0.4);
  }

  // The build into the first move: a riser and a snare roll over the intro's second bar.
  const drop = grooveFrom * beat;
  if (moves.length) {
    add('riser', drop - beat * 4, beat * 4, 0, 0.16);
    for (let i = 0; i < 8; i++) add('snare', drop - beat * 2 + i * beat / 4, 0.12, 0, 0.05 + i * 0.022);
    add('crash', drop, 2.2, 0, 0.2);
  }
  for (const scene of moves) {
    const move = scene.move!;
    add('tock', scene.land, 0.12, move.capture ? 160 : 230, move.capture ? 0.55 : 0.38);
    if (move.san.includes('+') || move.san.includes('#')) add('pluck', scene.land, 0.3, midi(88), 0.05, 0.2);
    if (!scene.key) continue;
    const chord = chordAt(Math.round(scene.land / beat));
    add('riser', scene.land - beat * 2, beat * 2, 0, 0.12);
    add('kick', scene.land, 0.9, 0, 0.62);
    add('crash', scene.land, 2.4, 0, 0.24);
    if (move.grade === 'blunder' || move.grade === 'mistake') {
      add('dive', scene.land, 1.1, midi(79), 0.14);
      [chord[0]! - 12, chord[0]! - 9, chord[0]! - 5].forEach(note => add('stab', scene.land, beat * 2, midi(note), 0.07));
    } else {
      chord.forEach(note => add('stab', scene.land, beat * 2, midi(note + 12), 0.065));
      add('pluck', scene.land + beat / 2, beat, midi(chord[2]! + 24), 0.05, 0.3);
    }
  }

  // The summary: drums stop on a crash, the end card closes on a chord.
  add('crash', ending.start, 2.8, 0, 0.18);
  add('kick', ending.start, 0.9, 0, 0.6);
  const close = ending.start + beat * 8;
  // A decided game resolves; a draw or a recap that stops mid-game stays open.
  const winner = finalWinner(timeline.review);
  const final = winner === null ? [60, 67, 72] : winner === 'draw' ? [57, 60, 64, 69] : [60, 64, 67, 72];
  final.forEach((note, index) => {
    add('pluck', close + index * beat / 2, beat * 3, midi(note + 12), 0.05, (index - 1.5) * 0.3);
    add('stab', close, beat * 6, midi(note), 0.035);
  });
  add('kick', close, 0.9, 0, 0.5);

  const sorted = notes.sort((a, b) => a.start - b.start);
  scores.set(timeline, sorted);
  return sorted;
}

/** Deterministic noise from the absolute sample index, so separately rendered chunks join without a seam. */
function noise(n: number, seed: number): number {
  let x = Math.imul(n ^ seed, 0x27d4eb2d);
  x ^= x >>> 15; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 2147483648 - 1;
}

const TAU = Math.PI * 2;
function saw(phase: number, harmonics: number): number {
  let value = 0;
  for (let k = 1; k <= harmonics; k++) value += Math.sin(phase * k) / k ** 1.25;
  return value * 0.55;
}

function voiceSample(note: MusicNote, age: number, n: number, seed: number): number {
  const d = note.duration;
  const release = Math.min(1, (d - age) / 0.012);
  switch (note.voice) {
    case 'pad': {
      const attack = Math.min(0.35, d / 3);
      const env = age < attack ? age / attack : (1 - (age - attack) / (d - attack)) ** 1.6;
      const phase = TAU * note.hz * age;
      return (Math.sin(phase) + 0.25 * Math.sin(phase * 2.003)) * env;
    }
    case 'pluck': {
      const env = Math.min(1, age / 0.004) * Math.exp(-7 * age / d) * release;
      const phase = TAU * note.hz * age;
      return 2 / Math.PI * Math.asin(Math.sin(phase)) * env;
    }
    case 'bass': {
      const env = Math.min(1, age / 0.005) * Math.exp(-3.5 * age / d) * release;
      return saw(TAU * note.hz * age, 5) * env;
    }
    case 'stab': {
      const env = Math.min(1, age / 0.004) * Math.exp(-5 * age / d) * release;
      return (saw(TAU * note.hz * age, 7) + saw(TAU * note.hz * 1.006 * age, 7)) * 0.5 * env;
    }
    case 'kick': {
      // 155 Hz falling to 45 Hz; the phase is the closed-form integral of that sweep.
      const tau = 0.042;
      const phase = TAU * (45 * age + 110 * tau * (1 - Math.exp(-age / tau)));
      return (Math.sin(phase) * Math.exp(-age / (d * 0.38)) + noise(n, seed) * Math.exp(-age / 0.002) * 0.25) * release;
    }
    case 'snare':
      return (noise(n, seed) * Math.exp(-age / 0.055) * 0.75 + Math.sin(TAU * 190 * age) * Math.exp(-age / 0.03) * 0.5) * release;
    case 'hat':
      return (noise(n, seed) - noise(n - 1, seed)) * 0.5 * Math.exp(-age / 0.016) * release;
    case 'crash': {
      const bright = (noise(n, seed) - noise(n - 1, seed)) * 0.5;
      return (bright * 0.7 + noise(n, seed) * 0.3) * Math.min(1, age / 0.003) * Math.exp(-age / (d * 0.28)) * release;
    }
    case 'riser': {
      const k = age / d;
      return (noise(n, seed) * k ** 2.4 * 0.5 + (noise(n, seed) - noise(n - 1, seed)) * 0.35 * k ** 3.5) * release;
    }
    case 'tock': {
      const knock = (noise(n, seed) + noise(n - 1, seed) + noise(n - 2, seed) + noise(n - 3, seed)) * 0.3;
      return (knock * Math.exp(-age / 0.005) + Math.sin(TAU * note.hz * age) * Math.exp(-age / 0.03) * 0.8) * release;
    }
    case 'dive': {
      // An exponential fall of three octaves over the note.
      const octaves = 3;
      const phase = TAU * note.hz * d * (1 - 2 ** (-octaves * age / d)) / (octaves * Math.LN2);
      return Math.sin(phase) * Math.min(1, age / 0.01) * Math.exp(-2.2 * age / d) * release;
    }
  }
}

function soft(x: number): number {
  const magnitude = Math.abs(x);
  return magnitude <= 0.6 ? x : Math.sign(x) * (0.6 + 0.38 * Math.tanh((magnitude - 0.6) / 0.38));
}

/**
 * Writes the soundtrack for [offset, offset + left.length / sampleRate) into the two channels. Every sound is a pure
 * function of absolute time, so chunks rendered separately and laid end to end equal one long render.
 */
export function synthesize(timeline: RecapTimeline, offset: number, left: Float32Array, right: Float32Array, sampleRate: number, volume: number): void {
  const score = musicScore(timeline);
  const first = Math.round(offset * sampleRate);
  const frames = left.length;
  for (let index = 0; index < score.length; index++) {
    const note = score[index]!;
    const from = Math.max(0, Math.ceil(note.start * sampleRate) - first);
    const to = Math.min(frames, Math.floor((note.start + note.duration) * sampleRate) - first);
    if (from >= to) continue;
    const angle = (note.pan + 1) * Math.PI / 4;
    const gainL = Math.cos(angle) * Math.SQRT2 * note.gain * volume, gainR = Math.sin(angle) * Math.SQRT2 * note.gain * volume;
    const seed = Math.imul(index + 1, 0x9e3779b1);
    for (let i = from; i < to; i++) {
      const n = first + i;
      const value = voiceSample(note, n / sampleRate - note.start, n, seed);
      left[i]! += value * gainL; right[i]! += value * gainR;
    }
  }
  for (let i = 0; i < frames; i++) {
    const time = (first + i) / sampleRate;
    const fade = Math.max(0, Math.min(1, time / 0.05, (timeline.duration - time) / 1.5));
    left[i] = soft(left[i]! * fade); right[i] = soft(right[i]! * fade);
  }
}

const CHUNK = 1;
const LOOKAHEAD = 3;

/**
 * Plays the soundtrack on a live context from `offset`, starting at context time `at`. Audio is synthesized a second
 * at a time a few seconds ahead of the playhead. Returns a function that stops playback.
 */
export function scheduleMusic(context: BaseAudioContext, destination: AudioNode, timeline: RecapTimeline,
  options: { offset: number; at: number; duration: number; volume: number }): () => void {
  const end = Math.min(timeline.duration, options.offset + options.duration);
  const length = end - options.offset;
  if (length <= 0) return () => undefined;
  const bus = context.createGain();
  bus.gain.setValueAtTime(0, options.at);
  bus.gain.linearRampToValueAtTime(1, options.at + Math.min(0.06, length / 4));
  bus.connect(destination);
  const offline = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext;
  const sources = new Set<AudioBufferSourceNode>();
  let scheduled = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer); timer = undefined; scheduled = length;
    for (const source of sources) { try { source.stop(); } catch { /* Already ended. */ } }
    sources.clear(); bus.disconnect();
  };
  const pump = () => {
    if (context.state === 'closed') { stop(); return; }
    while (scheduled < length && (offline || options.at + scheduled < context.currentTime + LOOKAHEAD)) {
      const seconds = Math.min(CHUNK, length - scheduled);
      const frames = Math.max(1, Math.round(seconds * context.sampleRate));
      const left = new Float32Array(frames), right = new Float32Array(frames);
      synthesize(timeline, options.offset + scheduled, left, right, context.sampleRate, options.volume);
      const buffer = context.createBuffer(2, frames, context.sampleRate);
      buffer.copyToChannel(left, 0); buffer.copyToChannel(right, 1);
      const source = context.createBufferSource();
      source.buffer = buffer; source.connect(bus);
      source.onended = () => sources.delete(source);
      source.start(options.at + scheduled);
      sources.add(source);
      scheduled += seconds;
    }
    if (scheduled >= length) { clearInterval(timer); timer = undefined; }
  };
  pump();
  if (scheduled < length) timer = setInterval(pump, 250);
  return stop;
}

export async function renderMusic(timeline: RecapTimeline, offset: number, seconds: number, volume: number): Promise<AudioBuffer> {
  const sampleRate = 48_000;
  const frames = Math.max(1, Math.ceil(seconds * sampleRate));
  const left = new Float32Array(frames), right = new Float32Array(frames);
  synthesize(timeline, offset, left, right, sampleRate, volume);
  const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate });
  buffer.copyToChannel(left, 0); buffer.copyToChannel(right, 1);
  return buffer;
}
