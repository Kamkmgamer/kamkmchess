import { describe, expect, it } from 'vitest';
import { CURATED_OPENING_SUITE, detectOpening, formatOpening } from './index.js';
import { parsePosition } from '../rules/index.js';

describe('ECO opening detection', () => {
  it('identifies classic openings by longest matching move prefix', () => {
    const najdorf = detectOpening(['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6', 'Be3'].map(san => ({ san })));
    expect(najdorf).toMatchObject({ eco: 'B90', name: 'Sicilian Defense: Najdorf Variation', ply: 10 });
    expect(formatOpening(najdorf)).toBe('B90 · Sicilian Defense: Najdorf Variation');
  });

  it('matches transpositions through normalized FEN lookup', () => {
    // 1. d4 e6 2. c4 d5 transposes to Queen's Gambit Declined (1. d4 d5 2. c4 e6)
    const qgd = detectOpening(['d4', 'e6', 'c4', 'd5'].map(san => ({ san })));
    expect(qgd).toMatchObject({ eco: 'D30', name: "Queen's Gambit Declined" });
  });

  it('returns null for empty games or non-standard starting positions', () => {
    expect(detectOpening([])).toBeNull();
    expect(detectOpening([{ san: 'e4' }], 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1')).toBeNull();
  });

  it('exposes valid FENs in the curated gauntlet opening suite', () => {
    expect(CURATED_OPENING_SUITE.length).toBeGreaterThanOrEqual(8);
    for (const preset of CURATED_OPENING_SUITE) {
      expect(() => parsePosition(preset.fen)).not.toThrow();
    }
  });
});
