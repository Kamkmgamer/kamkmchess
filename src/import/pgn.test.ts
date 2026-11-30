import { describe, expect, it } from 'vitest';
import { describeImportedGame, importPgn, PgnImportError } from './pgn.js';

const LICHESS = `[Event "Rated blitz game"]
[Site "https://lichess.org/abcdEFGH"]
[Date "2026.11.02"]
[White "alice"]
[Black "bob"]
[Result "0-1"]
[Termination "Normal"]

1. f3 e5 2. g4?? Qh4# 0-1`;

const CHESS_COM = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2024.01.01"]
[White "Timeout_King"]
[Black "Gravity_Chess"]
[Result "0-1"]
[Termination "Gravity_Chess won by resignation"]

1. e4 {[%clk 0:03:00]} 1... c5 {[%clk 0:03:00]} 2. Nc3 {[%clk 0:02:59.9]} 2... Nc6 (2... d6 3. f4) 3. Nf3 $1 g6 0-1`;

describe('PGN import', () => {
  it('reads tags, moves and a checkmate the board confirms', () => {
    const [game] = importPgn(LICHESS);
    expect(game!.players).toEqual({ white: 'alice', black: 'bob' });
    expect(game!.moves.map(move => move.label)).toEqual(['1.f3', '1...e5', '2.g4', '2...Qh4#']);
    expect(game!.result).toEqual({ kind: 'final', winner: 'black', reason: 'checkmate' });
    expect(game!.date).toBe('2026-11-02');
    expect(game!.warning).toBeNull();
    expect(describeImportedGame(game!)).toBe('alice vs bob · 0–1 · 2026-11-02');
  });

  it('ignores clocks, annotations and side lines, and keeps names out of the termination', () => {
    const [game] = importPgn(CHESS_COM);
    expect(game!.moves.map(move => move.san)).toEqual(['e4', 'c5', 'Nc3', 'Nc6', 'Nf3', 'g6']);
    // "Timeout_King" must not read as a loss on time.
    expect(game!.result).toEqual({ kind: 'final', winner: 'black', reason: 'resignation' });
  });

  it('keeps an unstated cause as unknown and an open result as unfinished', () => {
    expect(importPgn('[Result "1-0"]\n\n1. e4 e5 2. Nf3 1-0')[0]!.result).toEqual({ kind: 'final', winner: 'white', reason: 'unknown' });
    expect(importPgn('1. d4 d5 *')[0]!.result).toEqual({ kind: 'unfinished' });
    expect(importPgn('1. d4 d5')[0]!.players).toEqual({ white: 'White', black: 'Black' });
  });

  it('starts from a FEN tag and labels Black-first moves', () => {
    const [game] = importPgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/7p/4K3 b - - 0 43"]\n\n43... h1=Q+ *');
    expect(game!.startingFen).toBe('4k3/8/8/8/8/8/7p/4K3 b - - 0 43');
    expect(game!.moves[0]).toMatchObject({ label: '43...h1=Q+', uci: 'h2h1q', side: 'black' });
  });

  it('stops before an illegal move and says where', () => {
    const [game] = importPgn('[Result "1-0"]\n\n1. e4 e5 2. Ke3 Nc6 1-0');
    expect(game!.moves).toHaveLength(2);
    expect(game!.warning).toBe('2.Ke3 is not a legal move, so the game stops before it.');
    // A record cut short is not the finished game its tag describes.
    expect(game!.result).toEqual({ kind: 'unfinished' });
  });

  it('reads every game of a multi-game file and gives each a stable id', () => {
    const games = importPgn(`${LICHESS}\n\n${CHESS_COM}`);
    expect(games).toHaveLength(2);
    expect(games[0]!.id).not.toBe(games[1]!.id);
    expect(importPgn(LICHESS)[0]!.id).toBe(games[0]!.id);
  });

  it('refuses empty text, other variants and unreadable starts', () => {
    expect(() => importPgn('  ')).toThrow(PgnImportError);
    expect(() => importPgn('[Variant "Atomic"]\n\n1. e4 *')).toThrow('Only standard chess');
    expect(() => importPgn('[FEN "not a position"]\n\n1. e4 *')).toThrow('position this page cannot read');
    expect(() => importPgn('1. Ke2 *')).toThrow('1.Ke2 is not a legal move');
  });

  it('finds draws the board shows when the tags do not say why', () => {
    const repetition = '[Result "1/2-1/2"]\n\n1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 1/2-1/2';
    expect(importPgn(repetition)[0]!.result).toEqual({ kind: 'final', winner: 'draw', reason: 'threefold-repetition' });
    expect(importPgn('[Result "1/2-1/2"]\n[Termination "Game drawn by agreement"]\n\n1. e4 e5 1/2-1/2')[0]!.result)
      .toEqual({ kind: 'final', winner: 'draw', reason: 'draw-agreement' });
  });
});
