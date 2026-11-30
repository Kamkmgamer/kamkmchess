import { GRADE_LABELS } from '../review/grades.js';
import type { MoveGrade } from '../review/grades.js';
import { replaySeed } from '../review/replay.js';
import type { GameReview, ReviewedMove } from '../review/review.js';

export type RecapMode = 'replay' | 'highlights';
export interface RecapScene {
  readonly kind: 'intro' | 'move' | 'ending';
  readonly start: number;
  readonly duration: number;
  /** When the scene's move reaches its square: on a beat, after the lead-in when the scene skips ahead. */
  readonly land: number;
  readonly move: ReviewedMove | null;
  readonly fen: string;
  readonly jump: boolean;
  /** A move that decides the game: it gets a breath before it, a hit in the music, a glow and time to read. */
  readonly key: boolean;
  readonly caption: string;
}
export interface RecapTimeline {
  readonly review: GameReview;
  readonly scenes: readonly RecapScene[];
  readonly duration: number;
  readonly bpm: number;
  readonly seed: number;
  readonly mode: RecapMode;
}

const BPM = 128;
/** Scene lengths in beats. The intro is two bars; the ending holds a summary for two bars and an end card after it. */
export const RECAP_BEATS = { intro: 8, jump: 3, breath: 2, key: 6, inaccuracy: 4, plain: 2, quick: 1, ending: 14, endCard: 8 } as const;

const INTEREST: Record<MoveGrade, number> = {
  great: 8, best: 1, good: 0, forced: 0, 'slight-inaccuracy': 2, inaccuracy: 3, mistake: 6, blunder: 9, unreviewed: 0,
};

export function isKeyMove(move: Pick<ReviewedMove, 'grade' | 'san'>): boolean {
  return INTEREST[move.grade] >= 6 || move.san.includes('#') || move.san.includes('=');
}

function moveBeats(move: ReviewedMove, index: number): number {
  if (isKeyMove(move)) return RECAP_BEATS.key;
  if (move.grade === 'inaccuracy') return RECAP_BEATS.inaccuracy;
  const quiet = (move.grade === 'best' || move.grade === 'good' || move.grade === 'forced') && !move.capture && !move.san.includes('+');
  // Quiet opening moves go by on every beat; the rest of the game gets two.
  return quiet && index < 16 ? RECAP_BEATS.quick : RECAP_BEATS.plain;
}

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

export function resultCaption(review: GameReview): string {
  const { winner, reason } = review.replay.result;
  const reasons = { checkmate: 'checkmate', resignation: 'resignation', timeout: 'time', 'illegal-move': 'illegal moves',
    stalemate: 'stalemate', 'threefold-repetition': 'repetition', 'fifty-move-rule': 'the fifty-move rule',
    'dead-position': 'insufficient material', 'draw-agreement': 'agreement', abandonment: 'abandonment', 'opening-reply-timeout': 'the opening reply deadline' };
  return winner === 'draw' ? `Draw by ${reasons[reason]}` : `${winner === 'white' ? 'White' : 'Black'} wins by ${reasons[reason]}`;
}

export function planRecap(review: GameReview, mode: RecapMode = 'replay'): RecapTimeline {
  const beat = 60 / BPM;
  const chosen = [...(mode === 'highlights' ? selectHighlights(review.moves) : new Set(review.moves.map((_, index) => index)))].sort((a, b) => a - b);
  const scenes: RecapScene[] = [];
  let beats = 0;
  scenes.push({ kind: 'intro', start: 0, duration: RECAP_BEATS.intro * beat, land: 0, move: null, fen: review.replay.startingFen, jump: false, key: false,
    caption: mode === 'highlights' ? 'Game highlights' : 'Game replay' });
  beats += RECAP_BEATS.intro;
  chosen.forEach((index, order) => {
    const move = review.moves[index]!;
    const jump = index !== (order ? chosen[order - 1]! + 1 : 0);
    const next = chosen[order + 1];
    // The scene before a decisive move holds two beats longer, so the music can rise into it.
    const breath = next === index + 1 && isKeyMove(review.moves[next]!);
    const lead = jump ? RECAP_BEATS.jump : 0;
    const length = lead + moveBeats(move, index) + (breath ? RECAP_BEATS.breath : 0);
    scenes.push({ kind: 'move', start: beats * beat, duration: length * beat, land: (beats + lead) * beat, move, fen: move.fenAfter, jump,
      key: isKeyMove(move), caption: move.san.endsWith('#') ? 'Checkmate' : GRADE_LABELS[move.grade] });
    beats += length;
  });
  scenes.push({ kind: 'ending', start: beats * beat, duration: RECAP_BEATS.ending * beat, land: beats * beat, move: review.moves.at(-1) ?? null,
    fen: review.moves.at(-1)?.fenAfter ?? review.replay.startingFen, jump: false, key: false, caption: resultCaption(review) });
  beats += RECAP_BEATS.ending;
  return { review, scenes, duration: beats * beat, bpm: BPM,
    seed: replaySeed(JSON.stringify([review.replay.startingFen, review.moves.map(move => move.uci), review.replay.result.winner])), mode };
}

export function sceneAt(timeline: RecapTimeline, seconds: number): RecapScene {
  return timeline.scenes.find(scene => seconds < scene.start + scene.duration) ?? timeline.scenes.at(-1)!;
}
