import type { ReviewLine, ReviewScore } from '../engines/review-score.js';
import type { MoveTacticalFacts } from './tactics.js';

export type MoveGrade =
  | 'brilliant'
  | 'great'
  | 'tricky'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder'
  | 'forced'
  | 'unreviewed';

export const GRADE_LABELS: Readonly<Record<MoveGrade, string>> = {
  brilliant: 'Brilliant',
  great: 'Great',
  tricky: 'Tricky',
  best: 'Best',
  excellent: 'Excellent',
  good: 'Good',
  book: 'Book',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  miss: 'Miss',
  blunder: 'Blunder',
  forced: 'Forced',
  unreviewed: 'Uncertain',
};

/** Chess.com-style short symbols shown on board badges, report cards, and move rows. */
export const GRADE_SYMBOLS: Readonly<Record<MoveGrade, string>> = {
  brilliant: '!!',
  great: '!',
  tricky: '!?',
  best: '★',
  excellent: '👍',
  good: '✓',
  book: '📖',
  inaccuracy: '?!',
  mistake: '?',
  miss: '✕',
  blunder: '??',
  forced: '→',
  unreviewed: '·',
};

/** Official Chess.com-inspired verdict palette. */
export const GRADE_COLORS: Readonly<Record<MoveGrade, string>> = {
  brilliant: '#1baca6',
  great: '#5c8bb0',
  tricky: '#9364e8',
  best: '#81b64c',
  excellent: '#96bc4b',
  good: '#96af8b',
  book: '#a88865',
  inaccuracy: '#e6b422',
  mistake: '#e6912c',
  miss: '#ff7769',
  blunder: '#ca3431',
  forced: '#6e7670',
  unreviewed: '#6e7670',
};

/** Ordered list of verdicts displayed in the Chess.com-style Report Card breakdown. */
export const REPORT_CARD_GRADES: readonly MoveGrade[] = [
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'book',
  'tricky',
  'inaccuracy',
  'mistake',
  'miss',
  'blunder',
];

export interface MoveAssessment {
  readonly grade: MoveGrade;
  readonly loss: number | null;
  readonly playedScore: ReviewScore;
  readonly bestMove: string;
  readonly bestSan: string;
  readonly depth: number;
  readonly explanation: string;
}

/**
 * Expected points in [0, 1] from the mover's perspective.
 * Uses Stockfish WDL directly when available, falling back to Chess.com / Lichess logistic curve on centipawns.
 */
export function expectedScore(line: ReviewLine): number | null {
  if (line.score.kind === 'mate') return line.score.value > 0 ? 1 : 0;
  if (line.wdl) return (line.wdl.win + line.wdl.draw / 2) / 1000;
  // Logistic fallback if WDL is absent: 1 / (1 + exp(-0.00368208 * cp))
  return 1 / (1 + Math.exp(-0.00368208 * line.score.value));
}

export interface AssessMoveOptions {
  readonly best: ReviewLine;
  readonly played: ReviewLine;
  readonly second: ReviewLine | undefined;
  readonly uci: string;
  readonly bestSan: string;
  readonly legalCount: number;
  readonly confirmed: boolean;
  readonly isBookMove?: boolean;
  readonly openingName?: string | null;
  readonly tactics?: MoveTacticalFacts;
  readonly opponentPrevGrade?: MoveGrade | null;
}

/**
 * Chess.com Classification V2 move grader using Expected Points lost
 * plus contextual tactical rules for Book, Brilliant (!!), Great (!),
 * Tricky (!?), and Miss (✕).
 */
export function assessMove(options: AssessMoveOptions): MoveAssessment {
  const {
    best, played, second, uci, bestSan, legalCount, confirmed,
    isBookMove = false, openingName = null, tactics, opponentPrevGrade = null,
  } = options;

  const bestValue = expectedScore(best);
  const playedValue = expectedScore(played);
  const loss = bestValue === null || playedValue === null ? null : Math.max(0, bestValue - playedValue);
  const bestDeepEnough = best.depth >= 8 || best.score.kind === 'mate';
  const playedDeepEnough = played.depth >= 8 || played.score.kind === 'mate';
  const stable = confirmed && best.bound === 'exact' && played.bound === 'exact'
    && bestDeepEnough && playedDeepEnough && bestValue !== null && playedValue !== null && playedValue <= bestValue + 0.03;

  const primary = best.pv[0] === uci;
  const secondValue = second && second.bound === 'exact' && second.depth === best.depth
    ? expectedScore(second)
    : null;

  let grade: MoveGrade = 'unreviewed';
  let explanation = 'Stockfish needs a deeper search here.';

  const allowsForcedMate = best.score.kind !== 'mate' && played.score.kind === 'mate' && played.score.value < 0;
  const missesForcedMate = best.score.kind === 'mate' && best.score.value > 0 && !(played.score.kind === 'mate' && played.score.value > 0);
  const alreadyGettingMated = best.score.kind === 'mate' && best.score.value < 0 && played.score.kind === 'mate' && played.score.value < 0;

  if (legalCount === 1) {
    grade = 'forced';
    explanation = 'The only legal move in this position.';
  } else if (isBookMove && (!stable || ((loss ?? 0) < 0.08 && !allowsForcedMate))) {
    grade = 'book';
    explanation = openingName ? `Book move — ${openingName}.` : 'A standard opening theory move.';
  } else if (stable && loss !== null) {
    // 1. Base Chess.com Expected Points loss thresholds
    if (alreadyGettingMated) {
      grade = primary ? 'best' : 'good';
      explanation = 'The position was already lost against forced mate.';
    } else if (allowsForcedMate) {
      grade = 'blunder';
      explanation = bestSan ? `This allows a forced checkmate! ${bestSan} was needed to defend.` : 'Allows a forced mate.';
    } else {
      if (primary || loss <= 0.002) {
        grade = 'best';
        explanation = tactics?.isCheckmate
          ? 'Checkmate! A clean finish.'
          : tactics?.isFork
            ? 'Best move — delivers a strong fork!'
            : "Stockfish's top choice in this position.";
      } else if (loss < 0.02) {
        grade = 'excellent';
        explanation = bestSan ? `Almost as strong as ${bestSan}.` : 'Nearly as good as the best move.';
      } else if (loss < 0.05) {
        grade = 'good';
        explanation = bestSan ? `A solid move, though ${bestSan} was slightly more accurate.` : 'A solid, playable move.';
      } else if (loss < 0.10) {
        grade = 'inaccuracy';
        explanation = bestSan
          ? `A slight slip that gives up some advantage. ${bestSan} was stronger.`
          : 'A slight inaccuracy.';
      } else if (loss < 0.20) {
        grade = 'mistake';
        explanation = tactics?.hangingPiece
          ? `This leaves your ${tactics.hangingPiece.role} on ${tactics.hangingPiece.square} vulnerable. ${bestSan} was much better.`
          : tactics?.bestCapturesFreePiece
            ? `This overlooks winning a ${tactics.bestCapturesFreePiece} with ${bestSan}.`
            : `A mistake that worsens your position. ${bestSan} was stronger.`;
      } else {
        grade = 'blunder';
        explanation = tactics?.hangingPiece
          ? `Blunder — leaves your ${tactics.hangingPiece.role} on ${tactics.hangingPiece.square} hanging! Play ${bestSan} instead.`
          : tactics?.bestCapturesFreePiece
            ? `Blunder — misses winning a free ${tactics.bestCapturesFreePiece} with ${bestSan}.`
            : `A major blunder that swings the game. ${bestSan} was needed.`;
      }

      // 2. Special override: Brilliant (!!) — top/near-top piece sacrifice in a non-trivial position
      const notAlreadyCompletelyWinning = bestValue < 0.90 || (secondValue !== null && bestValue - secondValue >= 0.12);
      if (
        (grade === 'best' || grade === 'excellent') &&
        tactics?.isSacrifice &&
        playedValue >= 0.45 &&
        notAlreadyCompletelyWinning
      ) {
        grade = 'brilliant';
        explanation = tactics.createsMateThreat
          ? `Brilliant! You sacrificed your ${tactics.sacrificedPiece ?? 'piece'} to unleash a mating attack!`
          : `Brilliant! A bold ${tactics.sacrificedPiece ?? 'piece'} sacrifice that maintains a strong position.`;
      }

      // 3. Special override: Great (!) — the ONLY good move in a critical turning-point position
      const isOnlyGoodMove = secondValue !== null && bestValue - secondValue >= 0.15;
      const punishesErrorUniquely =
        (opponentPrevGrade === 'blunder' || opponentPrevGrade === 'mistake') &&
        bestValue >= 0.65 &&
        secondValue !== null &&
        bestValue - secondValue >= 0.10;
      if ((grade === 'best' || (grade === 'excellent' && loss <= 0.005)) && (isOnlyGoodMove || punishesErrorUniquely)) {
        grade = 'great';
        explanation = punishesErrorUniquely
          ? 'Great move! You found the critical move to punish your opponent.'
          : 'Great move — the only strong move in a critical position.';
      }

      // 4. Special override: Tricky (!?) — Good move or Inaccuracy posing a practical tactical threat
      const posesPracticalThreat = Boolean(
        tactics &&
        (tactics.isSacrifice || tactics.isFork || tactics.createsMateThreat || (tactics.isCheck && loss < 0.06)),
      );
      if (
        (grade === 'good' || grade === 'inaccuracy') &&
        !primary &&
        posesPracticalThreat &&
        !tactics?.bestHasSameTactic
      ) {
        grade = 'tricky';
        explanation = tactics?.isSacrifice
          ? `Tricky! Offering your ${tactics.sacrificedPiece ?? 'piece'} creates tough complications, though ${bestSan} was objectively stronger.`
          : tactics?.createsMateThreat
            ? `Tricky! Sets up a dangerous checkmate threat that demands precision, even though ${bestSan} was stronger.`
            : tactics?.isFork
              ? `Tricky! Creates an awkward fork for your opponent, though ${bestSan} was slightly better.`
              : `Tricky practical move that puts pressure on your opponent, though ${bestSan} was stronger.`;
      }

      // 5. Special override: Miss (✕) — failing to capitalize on a mate, opponent blunder, or clear winning tactic
      const failedPunishment =
        (opponentPrevGrade === 'blunder' || opponentPrevGrade === 'mistake') &&
        bestValue >= 0.65 &&
        playedValue <= 0.58;
      const squanderedWinningShot = bestValue >= 0.72 && playedValue <= 0.55;
      if ((grade === 'mistake' || grade === 'blunder') && (missesForcedMate || failedPunishment || squanderedWinningShot)) {
        grade = 'miss';
        explanation = missesForcedMate
          ? `Miss! You had a forced checkmate starting with ${bestSan}.`
          : tactics?.bestCapturesFreePiece
            ? `Miss! You could have won a ${tactics.bestCapturesFreePiece} with ${bestSan}.`
            : failedPunishment
              ? `Miss! You had a chance to punish your opponent's error with ${bestSan}.`
              : `Miss! ${bestSan} would have seized a winning advantage.`;
      }
    }
  }

  return {
    grade,
    loss,
    playedScore: played.score,
    bestMove: best.pv[0] ?? uci,
    bestSan,
    depth: Math.min(best.depth, played.depth),
    explanation,
  };
}
