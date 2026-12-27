import { describe, expect, it } from 'vitest';
import { exportPgn, exportReplayPgn, parsePgn } from './index.js';

describe('PGN export and import', () => {
  it('round-trips a game with ECO headers, comments, and mate result', () => {
    const pgn = exportPgn({
      white: 'Alice',
      black: 'Claude Opus',
      startingFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      moves: [
        { san: 'e4', comment: 'Take the center' },
        { san: 'e5' },
        { san: 'Qh5' },
        { san: 'Nc6' },
        { san: 'Bc4' },
        { san: 'Nf6' },
        { san: 'Qxf7#' },
      ],
      result: '1-0',
      termination: 'checkmate',
    });

    expect(pgn).toContain('[White "Alice"]');
    expect(pgn).toContain('[Black "Claude Opus"]');
    expect(pgn).toContain('[ECO "C20"]');
    expect(pgn).toContain('{Take the center}');
    expect(pgn).toContain('Qxf7#');

    const parsed = parsePgn(pgn);
    expect(parsed.white).toBe('Alice');
    expect(parsed.black).toBe('Claude Opus');
    expect(parsed.moves).toHaveLength(7);
    expect(parsed.moves[6]?.san).toBe('Qxf7#');
    expect(parsed.replay.result).toMatchObject({ kind: 'final', winner: 'white', reason: 'checkmate' });
  });

  it('parses Lichess/Chess.com PGNs with clocks, nested variations, NAGs, and 0-0 castling', () => {
    const raw = `
[Event "Rated Blitz game"]
[White "PlayerA"]
[Black "PlayerB"]
[Result "0-1"]

1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:03:00]} 2. Nf3! Nc6?! (2... Nf6 3. Nxe5 d6)
3. Bb5 $1 a6 4. Ba4 Nf6 5. 0-0 Be7 0-1
`;
    const parsed = parsePgn(raw);
    expect(parsed.moves.map(m => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7']);
    expect(parsed.resultToken).toBe('0-1');
    expect(parsed.replay.result).toMatchObject({ kind: 'final', winner: 'black' });
  });

  it('supports custom FEN starting positions', () => {
    const pgn = `[SetUp "1"]\n[FEN "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"]\n[Result "1-0"]\n\n1. Rd8# 1-0`;
    const parsed = parsePgn(pgn);
    expect(parsed.startingFen).toBe('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    expect(parsed.moves).toHaveLength(1);
    expect(parsed.moves[0]?.uci).toBe('d1d8');
  });

  it('preserves unfinished games and missing results through review and export', () => {
    for (const input of ['1. e4 e5 *', '1. e4 e5']) {
      const { replay } = parsePgn(input);
      expect(replay.result).toEqual({ kind: 'unfinished' });
      const exported = exportReplayPgn(replay);
      expect(exported).toContain('[Result "*"]');
      expect(exported.trim()).toMatch(/e5 \*$/);
      expect(exported).not.toContain('[Termination');
    }
  });

  it('rejects illegal moves cleanly', () => {
    expect(() => parsePgn('1. e4 e5 2. Ke8')).toThrow(/Invalid or illegal move/);
  });
});
