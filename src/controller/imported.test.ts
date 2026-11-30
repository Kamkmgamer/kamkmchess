import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { openGameStore } from '../storage/index.js';
import { captureReplay } from '../review/replay.js';
import { createRestartSetup, getOrCreateGameController, GameControllerError, importedMoveCount, releaseGameController } from './index.js';
import type { GameControllerSetupV1 } from './index.js';
import type { CoordinateMove } from '../rules/index.js';

const RUY_LOPEZ: readonly CoordinateMove[] = [
  { from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }, { from: 'g1', to: 'f3' }, { from: 'b8', to: 'c6' }, { from: 'f1', to: 'b5' },
];

async function fixture(extra: Partial<GameControllerSetupV1> = {}) {
  const gameId = crypto.randomUUID();
  const store = await openGameStore({ factory: new IDBFactory(), databaseName: gameId, now: () => 1_000 });
  const options = { gameId, store, clockPolicy: { maxReferenceDivergenceMs: 5 },
    timeSource: { sample: (at = 1_000) => ({ monotonicMs: 1_000, wallTimeMs: at }) } };
  const controller = getOrCreateGameController(options);
  const setup: GameControllerSetupV1 = { humanSide: 'white', namespace: { kind: 'guest' }, ownershipEpoch: 0,
    timeControl: { startingTimeMs: 100_000, incrementMs: 0 }, ...extra };
  return { options, controller, store, setup };
}

describe('games that start with imported moves', () => {
  it('keeps the imported moves as ordinary history, continues after them, and survives a reload', async () => {
    const { controller, store, setup, options } = await fixture({ startingMoves: RUY_LOPEZ, startingMovesSource: 'lichess' });
    try {
      const initial = await controller.initialize(setup);
      expect(initial.checkpoint.rules.moves.map(move => move.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
      expect(initial.checkpoint.rules.currentFen).toBe('r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3');
      expect(initial.checkpoint.rules.sideToMove).toBe('black');
      expect(initial.position.fen).toBe(initial.checkpoint.rules.currentFen);
      expect(importedMoveCount(initial.checkpoint)).toBe(5);
      expect(initial.checkpoint.extensions['imported-prefix']?.data).toMatchObject({ plyCount: 5, source: 'lichess' });
      // One import event backs every seeded move, so archive integrity holds.
      const saved = await store.readGame(initial.checkpoint.gameId);
      const imported = saved!.events.find(event => event.kind === 'moves-imported');
      expect(imported).toBeDefined();
      expect(new Set(initial.checkpoint.rules.moves.map(move => move.eventId))).toEqual(new Set([imported!.eventId]));
      expect(new Set(initial.checkpoint.rules.moves.map(move => move.moveId)).size).toBe(5);

      let snapshot = await controller.startGame(initial.fence);
      const played = await controller.dispatch({ schemaVersion: 1, kind: 'human-move', fence: snapshot.fence, move: { from: 'a7', to: 'a6' } });
      expect(played.kind).toBe('accepted');
      snapshot = played.snapshot;
      expect(snapshot.checkpoint.rules.moves.map(move => move.san).at(-1)).toBe('a6');

      // The replay a video uses covers the imported opening and the continuation.
      const replay = captureReplay(snapshot.checkpoint, { white: 'White', black: 'Black' }, { allowUnfinished: true });
      expect(replay.moves.map(move => move.label)).toEqual(['1.e4', '1...e5', '2.Nf3', '2...Nc6', '3.Bb5', '3...a6']);
      expect(replay.result).toEqual({ kind: 'unfinished' });

      releaseGameController({ gameId: options.gameId, registryScope: 'guest', controller });
      const restored = getOrCreateGameController(options);
      await restored.initialize();
      const reloaded = await restored.reconcile();
      expect(reloaded.checkpoint.rules.moves).toHaveLength(6);
      expect(importedMoveCount(reloaded.checkpoint)).toBe(5);
    } finally { store.close(); }
  }, 60_000);

  it('never undoes into the imported moves', async () => {
    const { controller, store, setup } = await fixture({ startingMoves: RUY_LOPEZ });
    try {
      const initial = await controller.initialize(setup);
      // Nothing has been played after the import, so there is nothing to undo.
      const untouched = await controller.undo((await controller.startGame(initial.fence)).fence);
      expect(untouched.checkpoint.rules.moves).toHaveLength(5);
      const played = await controller.dispatch({ schemaVersion: 1, kind: 'human-move', fence: untouched.fence, move: { from: 'g8', to: 'f6' } });
      expect(played.kind).toBe('accepted');
      const undone = await controller.undo(played.snapshot.fence);
      expect(undone.checkpoint.rules.moves).toHaveLength(5);
      const again = await controller.undo(undone.fence);
      expect(again.checkpoint.rules.moves).toHaveLength(5);
      expect(again.checkpoint.rules.currentFen).toBe(initial.checkpoint.rules.currentFen);
    } finally { store.close(); }
  }, 60_000);

  it('counts imported positions toward repetition and ends a game the import already finished', async () => {
    const shuffle: CoordinateMove[] = [
      { from: 'g1', to: 'f3' }, { from: 'g8', to: 'f6' }, { from: 'f3', to: 'g1' }, { from: 'f6', to: 'g8' },
      { from: 'g1', to: 'f3' }, { from: 'g8', to: 'f6' }, { from: 'f3', to: 'g1' }, { from: 'f6', to: 'g8' },
    ];
    const repeated = await fixture({ startingMoves: shuffle });
    try {
      const snapshot = await repeated.controller.initialize(repeated.setup);
      expect(snapshot.checkpoint.result).toMatchObject({ kind: 'final', winner: 'draw', reason: 'threefold-repetition' });
    } finally { repeated.store.close(); }
    const mated = await fixture({ startingMoves: [{ from: 'f2', to: 'f3' }, { from: 'e7', to: 'e5' }, { from: 'g2', to: 'g4' }, { from: 'd8', to: 'h4' }] });
    try {
      const snapshot = await mated.controller.initialize(mated.setup);
      expect(snapshot.checkpoint.result).toMatchObject({ kind: 'final', winner: 'black', reason: 'checkmate' });
    } finally { mated.store.close(); }
  }, 60_000);

  it('refuses an illegal imported move', async () => {
    const { controller, store, setup } = await fixture({ startingMoves: [{ from: 'e2', to: 'e5' }] });
    try {
      await expect(controller.initialize(setup)).rejects.toBeInstanceOf(GameControllerError);
    } finally { store.close(); }
  });

  it('keeps the imported moves on Restart', async () => {
    const { controller, store, setup } = await fixture({ startingMoves: RUY_LOPEZ, startingMovesSource: 'pgn' });
    try {
      const initial = await controller.initialize(setup);
      const restart = createRestartSetup(initial);
      expect(restart.startingMoves).toEqual(RUY_LOPEZ);
      expect(restart.startingMovesSource).toBe('pgn');
    } finally { store.close(); }
  });
});
