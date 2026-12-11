import { describe, expect, it } from 'vitest';
import { recapCheckpoint } from '../../tests/support/recap.js';
import { captureOnlineReplay, capturePublicOnlineReplay } from './online-replay.js';
import type { OnlinePublicReplay } from '../online/history.js';

function view(): Parameters<typeof captureOnlineReplay>[0] {
  const checkpoint = recapCheckpoint();
  return { matchId: 'online-recap', startingFen: checkpoint.rules.startingFen, positionFen: checkpoint.rules.currentFen,
    result: { kind: 'win', winner: 'black', reason: 'checkmate' },
    seats: ['white', 'black'].map(seat => ({ seat: seat === 'white' ? 'white' : 'black', publicLabel: seat === 'white' ? 'Alice' : 'Bob',
      control: { kind: 'human' }, controlEpoch: 1, illegalAttemptsSpent: 0, formatCorrectionsSpent: 0 })),
    moves: checkpoint.rules.moves.map((move, index) => ({ version: index + 1, seat: index % 2 ? 'black' : 'white',
      uci: move.from + move.to + (move.promotion ?? ''), san: move.san, resultingFen: move.fenAfter })),
  };
}
describe('online recap adapter', () => {
  it('verifies public move data and excludes participant credentials', () => {
    const replay = captureOnlineReplay(view(), 'account:example');
    expect(replay.scope).toBe('online:account:example');
    expect(replay.moves.at(-1)!.san).toBe('Qh4#'); expect(replay.players.white).toBe('Alice');
    expect(replay).not.toHaveProperty('seats'); expect(replay).not.toHaveProperty('clock');
  });
  it('preserves abandonment and rejects aborted or incomplete games', () => {
    const original = view();
    expect(captureOnlineReplay({ ...original, result: { kind: 'win', winner: 'black', reason: 'abandonment' } }, 'guest').result).toMatchObject({ kind: 'final', reason: 'abandonment' });
    expect(() => captureOnlineReplay({ ...original, result: { kind: 'abort', winner: null, reason: 'abort' } }, 'guest')).toThrow('scored');
    expect(() => captureOnlineReplay({ ...original, moves: [] }, 'guest')).toThrow('match');
  });
  it('includes the public player and agent or engine controlling each seat', () => {
    const original = view();
    const white = original.seats[0]!;
    const black = original.seats[1]!;
    const agent = captureOnlineReplay({ ...original, seats: [white, { ...black, control: { kind: 'agent', modelLabel: 'Claude' } }] }, 'guest');
    expect(agent.players).toEqual({ white: 'Alice', black: 'Bob (agent: Claude)' });
    const engine = captureOnlineReplay({ ...original, seats: [white, { ...black, control: { kind: 'engine', modelLabel: 'Stockfish' } }] }, 'guest');
    expect(engine.players.black).toBe('Bob (engine: Stockfish)');
    // The browser engine is named after its model already.
    const browser = captureOnlineReplay({ ...original, seats: [white,
      { ...black, publicLabel: 'Stockfish 19 Lite', control: { kind: 'engine', modelLabel: 'Stockfish 19 Lite (browser)' } }] }, 'guest');
    expect(browser.players.black).toBe('Stockfish 19 Lite (engine)');
  });
});

describe('the published replay adapter', () => {
  function published(): OnlinePublicReplay {
    const source = view();
    return {
      schemaVersion: 2, matchId: 'published-recap', variant: 'orthodox', startingFen: source.startingFen,
      timeControl: { startingTimeMs: 300_000, incrementMs: 3_000 }, gameKind: 'friend', scored: true,
      attribution: { source: 'declared', providerVerified: false },
      participants: [
        { seat: 'white', publicLabel: 'Alice', control: { kind: 'human', declaration: 'declared' } },
        { seat: 'black', publicLabel: 'Bob', control: { kind: 'agent', modelLabel: 'Claude', declaration: 'declared' } },
      ],
      moves: source.moves.map(move => ({ version: move.version, seat: move.version % 2 ? 'white' : 'black', uci: move.uci, san: move.san,
        control: { kind: 'human', declaration: 'declared' } })),
      terminal: null,
      result: { kind: 'win', winner: 'black', reason: 'checkmate' },
      rulesPolicyVersion: 'online-rules/1',
      completedAt: '2026-12-01T10:00:00Z',
    };
  }

  it('plays the published moves again and keeps the public names', () => {
    const replay = capturePublicOnlineReplay(published());
    expect(replay.moves.at(-1)!.san).toBe('Qh4#');
    expect(replay.moves.at(-1)!.fenAfter).toBe(view().positionFen);
    expect(replay.players).toEqual({ white: 'Alice', black: 'Bob (agent: Claude)' });
    expect(replay.result).toMatchObject({ kind: 'final', winner: 'black', reason: 'checkmate' });
  });

  it('refuses a replay whose moves do not replay', () => {
    const broken = published();
    expect(() => capturePublicOnlineReplay({ ...broken, moves: [{ ...broken.moves[0]!, uci: 'e2e5' }] })).toThrow();
  });

  it('refuses a result it cannot read', () => {
    expect(() => capturePublicOnlineReplay({ ...published(), result: { kind: 'win', winner: 'black', reason: 'mystery' } })).toThrow('result');
  });
});
