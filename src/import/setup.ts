import type { CoordinateMove, Promotion, Square } from '../rules/index.js';
import type { ImportedGame } from './pgn.js';

/** An imported game to continue, after its first `ply` moves. */
export interface SetupImport {
  readonly game: ImportedGame;
  readonly ply: number;
}

/** The position an import continues from. */
export function importedPosition(imported: SetupImport): string {
  return imported.ply > 0 ? imported.game.moves[imported.ply - 1]!.fenAfter : imported.game.startingFen;
}

/** A replay's coordinate text as a move the controller accepts. */
export function coordinateMove(uci: string): CoordinateMove {
  return { from: uci.slice(0, 2) as Square, to: uci.slice(2, 4) as Square, ...(uci.length > 4 ? { promotion: uci[4] as Promotion } : {}) };
}
