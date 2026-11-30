import { GRADE_LABELS } from '../review/grades.js';
import type { MoveGrade } from '../review/grades.js';
import { replaySeed } from '../review/replay.js';
import type { RecapReason, RecapResult } from '../review/replay.js';
import type { GameReview, ReviewedMove } from '../review/review.js';

export type RecapMode = 'replay' | 'highlights';
export interface RecapScene {
  readonly kind: 'intro' | 'move' | 'ending';
  readonly start: number;
  readonly duration: number;
  readonly move: ReviewedMove | null;
  readonly fen: string;
  readonly jump: boolean;
  readonly caption: string;
}
/** The inclusive zero-based move indices a recap covers. */
export interface RecapRange { readonly from: number; readonly to: number }
export interface RecapTimeline {
  readonly review: GameReview;
  /** The moves this recap covers; the review may hold more. */
  readonly range: RecapRange;
  readonly scenes: readonly RecapScene[];
  readonly duration: number;
  readonly bpm: number;
  readonly seed: number;
  readonly mode: RecapMode;
}

const INTEREST: Record<MoveGrade, number> = {
  great: 8, best: 1, good: 0, forced: 0, 'slight-inaccuracy': 2, inaccuracy: 3, mistake: 6, blunder: 9, unreviewed: 0,
};

function selectHighlights(moves: readonly ReviewedMove[]): Set<number> {
  const selected = new Set<number>();
  // Establish the opening and include the actual finish even in quiet games.
  for (let i = 0; i < Math.min(4, moves.length); i++) selected.add(i);
  for (let i = Math.max(0, moves.length - 5); i < moves.length; i++) selected.add(i);
  const candidates = moves.map((move, index) => ({ index, weight: INTEREST[move.grade] + (move.san.includes('#') ? 12 : move.san.includes('=') ? 5 : 0) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  const centers: number[] = [];
  for (const candidate of candidates) {
    if (centers.length >= 6 || candidate.weight < 3 || centers.some(index => Math.abs(index - candidate.index) < 4)) continue;
    centers.push(candidate.index);
    for (let i = Math.max(0, candidate.index - 2); i <= Math.min(moves.length - 1, candidate.index + 2); i++) selected.add(i);
  }
  return selected;
}

const REASON_WORDS: Record<Exclude<RecapReason, 'unknown'>, string> = {
  checkmate: 'checkmate', resignation: 'resignation', timeout: 'time', 'illegal-move': 'illegal moves',
  stalemate: 'stalemate', 'threefold-repetition': 'repetition', 'fifty-move-rule': 'the fifty-move rule',
  'dead-position': 'insufficient material', 'draw-agreement': 'agreement', abandonment: 'abandonment', 'opening-reply-timeout': 'the opening reply deadline',
};

export function resultCaption(review: GameReview): string {
  return resultText(review.replay.result);
}

/** A result in words, such as "Black wins by checkmate" or "Draw". */
export function resultText(result: RecapResult): string {
  if (result.kind !== 'final') return 'Game in progress';
  const outcome = result.winner === 'draw' ? 'Draw' : `${result.winner === 'white' ? 'White' : 'Black'} wins`;
  if (result.reason === 'unknown') return outcome;
  return `${outcome} by ${REASON_WORDS[result.reason]}`;
}

/** Clamps a requested range to the reviewed moves. Without a request the recap covers every reviewed move. */
export function clampRange(review: GameReview, range?: RecapRange): RecapRange {
  const last = review.moves.length - 1;
  if (last < 0) return { from: 0, to: -1 };
  const to = Math.max(0, Math.min(last, Math.trunc(range?.to ?? last)));
  const from = Math.max(0, Math.min(to, Math.trunc(range?.from ?? 0)));
  return { from, to };
}

/** True when the recap ends on the game's actual last move, so the stored result belongs on its final card. */
export function reachesResult(timeline: Pick<RecapTimeline, 'review' | 'range'>): boolean {
  return timeline.review.replay.result.kind === 'final' && timeline.range.to === timeline.review.replay.moves.length - 1;
}

export function planRecap(review: GameReview, mode: RecapMode = 'replay', requested?: RecapRange): RecapTimeline {
  const range = clampRange(review, requested);
  const moves = review.moves.slice(range.from, range.to + 1);
  const scenes: RecapScene[] = [];
  const chosen = mode === 'highlights' ? selectHighlights(moves) : new Set(moves.map((_, index) => index));
  let time = 0;
  const add = (scene: Omit<RecapScene, 'start'>) => { scenes.push({ ...scene, start: time }); time += scene.duration; };
  const startFen = moves[0]?.fenBefore ?? review.replay.startingFen;
  const opening = mode === 'highlights' ? 'Game highlights' : 'Game replay';
  add({ kind: 'intro', duration: 2, move: null, fen: startFen, jump: false, caption: range.from > 0 && moves[0] ? `From ${moves[0].label}` : opening });
  let previous = -1;
  for (const [index, move] of moves.entries()) {
    if (!chosen.has(index)) continue;
    const important = INTEREST[move.grade] >= 3 || move.san.includes('#') || move.san.includes('=');
    const jump = index !== previous + 1;
    add({ kind: 'move', duration: important ? 3 : jump ? 2 : 1, move, fen: move.fenAfter, jump,
      caption: move.san.endsWith('#') ? 'Checkmate' : GRADE_LABELS[move.grade] });
    previous = index;
  }
  const last = moves.at(-1) ?? null;
  const finished = reachesResult({ review, range });
  add({ kind: 'ending', duration: finished ? 4 : 3, move: last, fen: last?.fenAfter ?? startFen, jump: false,
    caption: finished ? resultCaption(review) : last ? `After ${last.label}` : 'Game in progress' });
  const resultKey = finished && review.replay.result.kind === 'final' ? review.replay.result.winner : 'unfinished';
  return { review, range, scenes, duration: time, bpm: 120,
    seed: replaySeed(JSON.stringify([review.replay.startingFen, moves.map(move => move.uci), resultKey])), mode };
}

export function sceneAt(timeline: RecapTimeline, seconds: number): RecapScene {
  return timeline.scenes.find(scene => seconds < scene.start + scene.duration) ?? timeline.scenes.at(-1)!;
}
