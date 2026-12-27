import { describe, expect, it } from 'vitest';
import { chess960Position, POSITION_PRESETS, randomChess960 } from './chess960.js';
import { parsePosition } from './position.js';

describe('Chess960 & position presets', () => {
  it('generates the standard starting position at Scharnagl index 518', () => {
    const std = chess960Position(518);
    expect(std.backRank).toBe('RNBQKBNR');
    expect(std.standardCastling).toBe(true);
    expect(std.fen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  });

  it('generates all 960 unique legal positions with king between rooks and opposite-color bishops', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 960; i += 1) {
      const pos = chess960Position(i);
      seen.add(pos.backRank);
      const firstRook = pos.backRank.indexOf('R');
      const king = pos.backRank.indexOf('K');
      const secondRook = pos.backRank.lastIndexOf('R');
      expect(firstRook).toBeLessThan(king);
      expect(king).toBeLessThan(secondRook);
      const firstBishop = pos.backRank.indexOf('B');
      const secondBishop = pos.backRank.lastIndexOf('B');
      expect(firstBishop % 2).not.toBe(secondBishop % 2);
      expect(() => parsePosition(pos.fen)).not.toThrow();
    }
    expect(seen.size).toBe(960);
  });

  it('picks a random non-standard 960 position and validates all presets', () => {
    const picked = randomChess960();
    expect(picked.index).not.toBe(518);
    for (const preset of POSITION_PRESETS) {
      expect(() => parsePosition(preset.fen)).not.toThrow();
    }
  });
});
