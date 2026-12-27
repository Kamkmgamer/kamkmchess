import { describe, expect, it } from 'vitest';
import { strengthUciCommands } from './browser.js';
import { createEngineSelection, engineSettings } from './local.js';
import { formatMultiPvLines } from './multi-pv.js';

describe('engine Elo strength and Multi-PV formatting', () => {
  it('generates calibrated UCI commands for full strength, UCI_Elo, and low Skill Level', () => {
    expect(strengthUciCommands(undefined)).toEqual([
      'setoption name UCI_LimitStrength value false',
      'setoption name Skill Level value 20',
    ]);
    expect(strengthUciCommands(1800)).toEqual([
      'setoption name Skill Level value 20',
      'setoption name UCI_LimitStrength value true',
      'setoption name UCI_Elo value 1800',
    ]);
    expect(strengthUciCommands(800)).toEqual([
      'setoption name UCI_LimitStrength value false',
      'setoption name Skill Level value 0',
    ]);
  });

  it('persists and validates optional Elo in engine selections', () => {
    const sel = createEngineSelection({ engineId: 'stockfish-lite', hashMb: 16, moveTimeMs: 1000, elo: 1500 });
    expect(engineSettings(sel).elo).toBe(1500);
    expect(() => createEngineSelection({ engineId: 'stockfish-lite', hashMb: 16, moveTimeMs: 1000, elo: 400 })).toThrow();
  });

  it('converts Multi-PV UCI lines into White-perspective scores and SAN continuations', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    const formatted = formatMultiPvLines(fen, [
      { multipv: 1, depth: 14, nodes: 10_000, score: { kind: 'cp', value: -25 }, wdl: null, bound: 'exact', pv: ['e7e5', 'g1f3', 'b8c6'] },
      { multipv: 2, depth: 14, nodes: 10_000, score: { kind: 'cp', value: -35 }, wdl: null, bound: 'exact', pv: ['c7c5', 'g1f3'] },
    ]);
    expect(formatted).toHaveLength(2);
    // Black-to-move -25 cp means White is +0.25 -> "+0.3"
    expect(formatted[0]?.scoreLabel).toBe('+0.3');
    expect(formatted[0]?.pvSan).toEqual(['1...e5', '2.Nf3', '2...Nc6']);
    expect(formatted[0]?.firstMove).toEqual({ from: 'e7', to: 'e5' });
  });
});
