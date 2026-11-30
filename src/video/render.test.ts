import { describe, expect, it } from 'vitest';
import { reviewedGame } from '../../tests/support/recap.js';
import { frameEvaluation, moveAccuracy, recapHeadline } from './render.js';

describe('video evaluation after the played move', () => {
  it('shows delivered checkmate as mate zero and keeps the winner for either color', () => {
    expect(frameEvaluation({ side: 'white', playedScore: { kind: 'mate', value: 1 } })).toMatchObject({ kind: 'mate', value: 0, winner: 'white' });
    const black = frameEvaluation({ side: 'black', playedScore: { kind: 'mate', value: 1 } });
    expect(black.kind).toBe('mate');
    if (black.kind === 'mate') { expect(black.winner).toBe('black'); expect(Math.abs(black.value)).toBe(0); }
  });
  it('advances a winning mate count without shortening an opponent mating sequence', () => {
    expect(frameEvaluation({ side: 'white', playedScore: { kind: 'mate', value: 3 } })).toMatchObject({ value: 2, winner: 'white' });
    expect(frameEvaluation({ side: 'black', playedScore: { kind: 'mate', value: -3 } })).toMatchObject({ value: 3, winner: 'white' });
    expect(frameEvaluation({ side: 'black', playedScore: { kind: 'cp', value: 250 } })).toEqual({ kind: 'cp', value: -250 });
  });
});

describe('video words', () => {
  it('scores accuracy on the published curve and leaves unreviewed moves out', () => {
    expect(moveAccuracy(0)).toBeCloseTo(100, 0);
    expect(moveAccuracy(0.1)!).toBeGreaterThan(moveAccuracy(0.2)!);
    expect(moveAccuracy(1)).toBe(0);
    expect(moveAccuracy(null)).toBeNull();
  });
  it('names the blunder that threw away a level game, and otherwise how the game ended', () => {
    const review = reviewedGame();
    expect(recapHeadline({ ...review, moves: review.moves.map(move => move.ply === 3 ? { ...move, grade: 'blunder' as const } : move) })).toBe('Even until 2.g4??');
    expect(recapHeadline(review)).toBe('Checkmate on move 2');
    expect(recapHeadline(reviewedGame(['e4', 'e5']))).toBe('Black wins by resignation');
  });
});
