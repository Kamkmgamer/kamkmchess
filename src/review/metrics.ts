import { parsePosition } from '../rules/index.js';
import type { MoveGrade } from './grades.js';
import type { GameReview, ReviewedMove } from './review.js';

export type GamePhase = 'opening' | 'middlegame' | 'endgame';

export interface PhaseSummary {
  readonly phase: GamePhase;
  readonly moves: number;
  readonly accuracy: number | null;
  readonly verdict: MoveGrade | null;
}

export interface SideAccuracy {
  readonly side: 'white' | 'black';
  readonly accuracy: number | null;
  readonly acpl: number | null;
  /** Chess.com-style estimated single-game performance rating (rounded to nearest 50). */
  readonly gameRating: number | null;
  readonly counts: Readonly<Record<MoveGrade, number>>;
  readonly phases: Readonly<Record<GamePhase, PhaseSummary>>;
}

export interface EvalGraphPoint {
  readonly ply: number;
  readonly label: string;
  readonly side: 'white' | 'black';
  readonly grade: MoveGrade;
  /** Normalized White winning chance in [0, 100], matching the evaluation bar. */
  readonly whitePercent: number;
  /** Signed centipawns from White's perspective, clamped to [-1000, 1000]. */
  readonly whiteCp: number;
  readonly mate: number | null;
}

const ALL_GRADES: readonly MoveGrade[] = [
  'brilliant', 'great', 'tricky', 'best', 'excellent', 'good', 'book',
  'inaccuracy', 'mistake', 'miss', 'blunder', 'forced', 'unreviewed',
];

function emptyGradeCounts(): Record<MoveGrade, number> {
  return {
    brilliant: 0, great: 0, tricky: 0, best: 0, excellent: 0, good: 0, book: 0,
    inaccuracy: 0, mistake: 0, miss: 0, blunder: 0, forced: 0, unreviewed: 0,
  };
}

/**
 * Expected-points-to-accuracy curve (0..100%) inspired by Chess.com CAPS2 / Lichess.
 * Maps small losses smoothly into the 80–100% band and severe blunders sharply downward.
 */
export function moveAccuracyPercent(loss: number): number {
  const winPercentDrop = Math.max(0, Math.min(100, loss * 100));
  const raw = 103.1668 * Math.exp(-0.04354 * winPercentDrop) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

/** Estimate White-perspective winning percentage in [0, 100] from a ReviewedMove's playedScore. */
export function moveWhitePercent(move: Pick<ReviewedMove, 'side' | 'playedScore'>): number {
  const sign = move.side === 'white' ? 1 : -1;
  if (move.playedScore.kind === 'mate') {
    const whiteWinning = (move.playedScore.value > 0) === (move.side === 'white');
    return whiteWinning ? 100 : 0;
  }
  const whiteCp = move.playedScore.value * sign;
  const pct = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * whiteCp)) - 1);
  return Math.max(0, Math.min(100, pct));
}

export function moveWhiteCp(move: Pick<ReviewedMove, 'side' | 'playedScore'>): number {
  const sign = move.side === 'white' ? 1 : -1;
  if (move.playedScore.kind === 'mate') {
    const whiteWinning = (move.playedScore.value > 0) === (move.side === 'white');
    return whiteWinning ? 1000 : -1000;
  }
  return Math.max(-1000, Math.min(1000, move.playedScore.value * sign));
}

/** Determine whether a position has entered the endgame based on remaining non-pawn material. */
function isEndgamePosition(fen: string): boolean {
  try {
    const pos = parsePosition(fen);
    const val: Record<string, number> = { q: 9, r: 5, b: 3, n: 3 };
    let whiteMat = 0, blackMat = 0, queens = 0;
    for (const p of pos.pieces) {
      if (p.type === 'p' || p.type === 'k') continue;
      if (p.type === 'q') queens += 1;
      const v = val[p.type] ?? 0;
      if (p.color === 'w') whiteMat += v; else blackMat += v;
    }
    return (whiteMat <= 13 && blackMat <= 13) || (queens === 0 && whiteMat <= 16 && blackMat <= 16);
  } catch {
    return false;
  }
}

/** Classify each move index into Opening, Middlegame, or Endgame. */
export function classifyGamePhases(moves: readonly ReviewedMove[]): readonly GamePhase[] {
  const phases: GamePhase[] = [];
  let inEndgame = false;
  let leftOpening = false;
  for (let i = 0; i < moves.length; i += 1) {
    const move = moves[i]!;
    if (!inEndgame && isEndgamePosition(move.fenBefore)) inEndgame = true;
    if (inEndgame) {
      phases.push('endgame');
      continue;
    }
    if (!leftOpening && (i >= 18 || (i >= 8 && move.grade !== 'book' && move.capture))) {
      leftOpening = true;
    }
    phases.push(!leftOpening && (move.grade === 'book' || i < 14) ? 'opening' : 'middlegame');
  }
  return phases;
}

/**
 * CAPS2-style criticality-weighted accuracy combining weighted arithmetic mean
 * and harmonic mean so big errors in critical positions matter more than quiet moves.
 */
function weightedCapsAccuracy(samples: readonly { acc: number; weight: number }[]): number | null {
  if (samples.length === 0) return null;
  let wSum = 0;
  let arithSum = 0;
  let harmDenom = 0;
  for (const s of samples) {
    const w = Math.max(0.25, s.weight);
    wSum += w;
    arithSum += s.acc * w;
    harmDenom += w / Math.max(10, s.acc);
  }
  const arith = arithSum / wSum;
  const harm = wSum / harmDenom;
  const blended = 0.65 * arith + 0.35 * harm;
  return Math.round(Math.max(0, Math.min(100, blended)) * 10) / 10;
}

/** Translate CAPS2 accuracy and move verdicts into a Chess.com-style Estimated Game Rating. */
export function estimateGameRating(accuracy: number | null, counts: Readonly<Record<MoveGrade, number>>, moveCount: number): number | null {
  if (accuracy === null || moveCount === 0) return null;
  // Calibrated curve: 50% -> ~650, 70% -> ~1250, 80% -> ~1600, 90% -> ~2100, 96%+ -> ~2500–2800.
  let rating = 250 + Math.pow(Math.max(0, accuracy) / 100, 1.9) * 2450;
  rating += (counts.brilliant * 90) + (counts.great * 45);
  rating -= (counts.blunder * 70) + (counts.miss * 40);
  // Dampen extreme ratings on very short games (< 10 moves for this side).
  const confidence = Math.min(1, moveCount / 10);
  rating = 1200 * (1 - confidence) + rating * confidence;
  const clamped = Math.max(200, Math.min(3100, rating));
  return Math.round(clamped / 50) * 50;
}

function phaseVerdict(accuracy: number | null, counts: Readonly<Record<MoveGrade, number>>): MoveGrade | null {
  if (accuracy === null) return null;
  if (counts.brilliant > 0 && accuracy >= 88) return 'brilliant';
  if (counts.great > 0 && accuracy >= 85) return 'great';
  if (accuracy >= 92) return 'best';
  if (accuracy >= 84) return 'excellent';
  if (accuracy >= 75) return 'good';
  if (accuracy >= 65) return 'inaccuracy';
  if (accuracy >= 50) return 'mistake';
  return 'blunder';
}

/** Compute CAPS2-style accuracy %, ACPL, Estimated Game Rating, phase grades, and verdict counts. */
export function computeReviewMetrics(review: GameReview): { readonly white: SideAccuracy; readonly black: SideAccuracy } {
  const movePhases = classifyGamePhases(review.moves);

  const computeSide = (side: 'white' | 'black'): SideAccuracy => {
    const counts = emptyGradeCounts();
    const samples: { acc: number; weight: number }[] = [];
    const cpLosses: number[] = [];

    const phaseSamples: Record<GamePhase, { acc: number; weight: number }[]> = { opening: [], middlegame: [], endgame: [] };
    const phaseCounts: Record<GamePhase, Record<MoveGrade, number>> = {
      opening: emptyGradeCounts(),
      middlegame: emptyGradeCounts(),
      endgame: emptyGradeCounts(),
    };
    const phaseMoveCount: Record<GamePhase, number> = { opening: 0, middlegame: 0, endgame: 0 };

    for (let i = 0; i < review.moves.length; i += 1) {
      const move = review.moves[i]!;
      if (move.side !== side) continue;
      const phase = movePhases[i] ?? 'middlegame';
      phaseMoveCount[phase] += 1;
      if (ALL_GRADES.includes(move.grade)) {
        counts[move.grade] += 1;
        phaseCounts[phase][move.grade] += 1;
      }

      // Critical positions (eval close to equal or turning point) carry higher weight than dead positions.
      const whitePct = moveWhitePercent(move);
      const tension = 1 - Math.abs(whitePct - 50) / 50; // 1.0 at equal, 0.0 at completely decided
      const criticality = 0.5 + 1.0 * tension;

      if (move.grade === 'book' || move.grade === 'forced') {
        samples.push({ acc: 100, weight: 0.4 });
        phaseSamples[phase].push({ acc: 100, weight: 0.5 });
        cpLosses.push(0);
      } else if (move.loss !== null && Number.isFinite(move.loss)) {
        const acc = moveAccuracyPercent(move.loss);
        samples.push({ acc, weight: criticality });
        phaseSamples[phase].push({ acc, weight: criticality });
        cpLosses.push(Math.min(1000, Math.round(move.loss * 600)));
      } else if (move.grade === 'best' || move.grade === 'great' || move.grade === 'brilliant') {
        samples.push({ acc: 100, weight: criticality });
        phaseSamples[phase].push({ acc: 100, weight: criticality });
        cpLosses.push(0);
      }
    }

    const accuracy = weightedCapsAccuracy(samples);
    const acpl = cpLosses.length > 0
      ? Math.round(cpLosses.reduce((sum, v) => sum + v, 0) / cpLosses.length)
      : null;
    const gameRating = estimateGameRating(accuracy, counts, samples.length);

    const buildPhase = (phase: GamePhase): PhaseSummary => {
      const pAcc = weightedCapsAccuracy(phaseSamples[phase]);
      return Object.freeze({
        phase,
        moves: phaseMoveCount[phase],
        accuracy: pAcc,
        verdict: phaseMoveCount[phase] > 0 ? phaseVerdict(pAcc, phaseCounts[phase]) : null,
      });
    };

    return Object.freeze({
      side,
      accuracy,
      acpl,
      gameRating,
      counts: Object.freeze(counts),
      phases: Object.freeze({
        opening: buildPhase('opening'),
        middlegame: buildPhase('middlegame'),
        endgame: buildPhase('endgame'),
      }),
    });
  };

  return Object.freeze({ white: computeSide('white'), black: computeSide('black') });
}

/** Build the ordered evaluation curve for the interactive Advantage Graph. */
export function buildEvalSeries(moves: readonly ReviewedMove[]): readonly EvalGraphPoint[] {
  return Object.freeze(moves.map(move => Object.freeze({
    ply: move.ply,
    label: move.label,
    side: move.side,
    grade: move.grade,
    whitePercent: moveWhitePercent(move),
    whiteCp: moveWhiteCp(move),
    mate: move.playedScore.kind === 'mate'
      ? move.playedScore.value * (move.side === 'white' ? 1 : -1)
      : null,
  })));
}

/** Build a focused, grounded prompt for an AI chess coach explaining one reviewed move. */
export function buildCoachPrompt(input: {
  readonly move: ReviewedMove;
  readonly bestContinuation: string;
  readonly playedContinuation: string;
  readonly opening?: string | null;
  readonly whiteName: string;
  readonly blackName: string;
}): { readonly instructions: string; readonly userPrompt: string } {
  const { move, bestContinuation, playedContinuation, opening, whiteName, blackName } = input;
  const instructions = [
    'You are a concise, encouraging chess coach.',
    'Explain the tactical and strategic difference between the played move and Stockfish\'s recommended move.',
    'Keep your answer under 120 words, structured as 2-3 short bullet points.',
    'Do not invent moves outside the given position and engine lines.',
  ].join(' ');

  const lines = [
    `Game: ${whiteName} (White) vs ${blackName} (Black)${opening ? ` — ${opening}` : ''}`,
    `Position before move (FEN): ${move.fenBefore}`,
    `Played move: ${move.label} (${move.grade}, ${move.explanation})`,
    `Stockfish top choice: ${move.bestSan || move.bestMove}`,
    bestContinuation ? `Best line: ${bestContinuation}` : '',
    playedContinuation ? `Line after played move: ${playedContinuation}` : '',
    move.loss !== null ? `Estimated win-chance drop: ${Math.round(move.loss * 100)}%` : '',
    'Explain clearly why the best move is stronger and what tactical or positional idea the player missed.',
  ].filter(Boolean);

  return { instructions, userPrompt: lines.join('\n') };
}
