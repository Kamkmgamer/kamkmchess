import { describe, expect, it } from 'vitest';
import { deletePuzzle, listPuzzles, recordPuzzleResult, saveBlundersFromReview, STARTER_PUZZLES } from './store.js';
import type { GameReview } from '../review/review.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

describe('personal puzzles store', () => {
  it('saves mistakes and blunders from a game review without duplicates and schedules spaced repetition', () => {
    const storage = memoryStorage();
    const review: GameReview = {
      engineId: 'stockfish-lite',
      replay: {
        gameId: 'game-42',
        scope: 'guest',
        lineId: 'l1',
        startingFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        moves: [],
        result: { kind: 'final', winner: 'black', reason: 'resignation', decidedAtMs: 0, eventId: 'e1' },
        players: { white: 'Alice', black: 'Stockfish' },
      },
      moves: [
        {
          ply: 1,
          uci: 'f2f3',
          san: 'f3',
          label: '1.f3',
          side: 'white',
          fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          fenAfter: 'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1',
          capture: false,
          grade: 'blunder',
          loss: 0.25,
          playedScore: { kind: 'cp', value: -200 },
          bestMove: 'e2e4',
          bestSan: 'e4',
          bestLine: ['e2e4', 'e7e5'],
          depth: 12,
          explanation: 'Stockfish prefers e4.',
        },
      ],
    };

    const now = 1_700_000_000_000;
    expect(saveBlundersFromReview(review, now, storage)).toBe(1);
    expect(saveBlundersFromReview(review, now, storage)).toBe(0);

    const list = listPuzzles(now, storage);
    expect(list[0]?.id).toBe('blunder:game-42:1');
    expect(list.length).toBe(STARTER_PUZZLES.length + 1);

    const solved = recordPuzzleResult('blunder:game-42:1', true, now, storage);
    expect(solved?.solvedCount).toBe(1);
    expect(solved?.nextDueMs).toBeGreaterThan(now);

    deletePuzzle('blunder:game-42:1', storage);
    expect(listPuzzles(now, storage).some(p => p.id === 'blunder:game-42:1')).toBe(false);
  });
});
