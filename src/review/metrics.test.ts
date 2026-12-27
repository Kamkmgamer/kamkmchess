import { describe, expect, it } from 'vitest';
import { buildCoachPrompt, buildEvalSeries, computeReviewMetrics, moveAccuracyPercent } from './metrics.js';
import type { GameReview, ReviewedMove } from './review.js';

function reviewedMove(overrides: Partial<ReviewedMove> & { ply: number; side: 'white' | 'black' }): ReviewedMove {
  return {
    uci: 'e2e4',
    san: 'e4',
    label: `${overrides.ply}.e4`,
    fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
    capture: false,
    grade: 'best',
    loss: 0,
    playedScore: { kind: 'cp', value: 25 },
    bestMove: 'e2e4',
    bestSan: 'e4',
    depth: 12,
    explanation: "Stockfish's first choice.",
    ...overrides,
  };
}

describe('review metrics and coach prompts', () => {
  it('computes accuracy, ACPL, grade counts, and evaluation graph series', () => {
    const review: GameReview = {
      engineId: 'stockfish-lite',
      replay: {
        gameId: 'g1',
        scope: 'guest',
        lineId: 'l1',
        startingFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        moves: [],
        result: { kind: 'final', winner: 'white', reason: 'checkmate', decidedAtMs: 0, eventId: 'e1' },
        players: { white: 'White', black: 'Black' },
      },
      moves: [
        reviewedMove({ ply: 1, side: 'white', grade: 'best', loss: 0, playedScore: { kind: 'cp', value: 30 } }),
        reviewedMove({ ply: 2, side: 'black', grade: 'blunder', loss: 0.35, playedScore: { kind: 'cp', value: -300 } }),
        reviewedMove({ ply: 3, side: 'white', grade: 'great', loss: 0, playedScore: { kind: 'mate', value: 1 } }),
      ],
    };

    const metrics = computeReviewMetrics(review);
    expect(metrics.white.accuracy).toBe(100);
    expect(metrics.white.gameRating).toBeGreaterThanOrEqual(1200);
    expect(metrics.white.phases.opening.moves).toBe(2);
    expect(metrics.white.counts.best).toBe(1);
    expect(metrics.white.counts.great).toBe(1);
    expect(metrics.black.counts.blunder).toBe(1);
    expect(metrics.black.accuracy).toBeLessThan(30);
    expect(moveAccuracyPercent(0)).toBeCloseTo(100, 1);

    const series = buildEvalSeries(review.moves);
    expect(series).toHaveLength(3);
    expect(series[1]?.whiteCp).toBe(300); // Black is -300 cp -> White is +300 cp
    expect(series[2]?.whitePercent).toBe(100);
  });

  it('builds a grounded coach prompt with opening and lines', () => {
    const move = reviewedMove({ ply: 2, side: 'black', label: '1...f6', grade: 'blunder', loss: 0.25, bestSan: 'e5' });
    const prompt = buildCoachPrompt({
      move,
      bestContinuation: '1...e5 2.Nf3',
      playedContinuation: '1...f6 2.Qh5+',
      opening: "B00 · King's Pawn Game",
      whiteName: 'Human',
      blackName: 'Model',
    });
    expect(prompt.instructions).toContain('chess coach');
    expect(prompt.userPrompt).toContain('Stockfish top choice: e5');
    expect(prompt.userPrompt).toContain('1...f6 2.Qh5+');
  });
});
