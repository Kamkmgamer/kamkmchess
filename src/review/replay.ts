import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import type { CoordinateMove, Position } from '../rules/index.js';
import type { GameCheckpointV1, GameResultV1 } from '../storage/types.js';

export interface ReplayMove {
  readonly uci: string;
  readonly san: string;
  readonly label: string;
  readonly side: 'white' | 'black';
  readonly fenBefore: string;
  readonly fenAfter: string;
  readonly capture: boolean;
}

type StoredFinalResult = Extract<GameResultV1, { kind: 'final' }>;
/** Why a recap ended. `unknown` covers imported results whose cause the record does not state. */
export type RecapReason = StoredFinalResult['reason'] | 'abandonment' | 'opening-reply-timeout' | 'unknown';
export type RecapResult =
  | { readonly kind: 'final'; readonly winner: StoredFinalResult['winner']; readonly reason: RecapReason; readonly eventId?: string; readonly decidedAtMs?: number }
  /** A game still in progress, or an imported record without a result. */
  | { readonly kind: 'unfinished' };

export interface GameReplay {
  readonly gameId: string;
  readonly scope: string;
  readonly lineId: string;
  readonly startingFen: string;
  readonly moves: readonly ReplayMove[];
  readonly result: RecapResult;
  readonly players: { readonly white: string; readonly black: string };
}

export function coordinateText(move: CoordinateMove): string { return move.from + move.to + (move.promotion ?? ''); }

/** The move number and SAN as a move list shows it, e.g. `12...Nf6`. */
export function moveLabel(position: Pick<Position, 'fullmoveNumber' | 'sideToMove'>, san: string): string {
  return `${position.fullmoveNumber}${position.sideToMove === 'w' ? '.' : '...'}${san}`;
}

/** A move of a replayed sequence that is not legal where it stands. */
export class ReplayMoveError extends Error {
  constructor(readonly index: number, message: string) { super(message); this.name = 'ReplayMoveError'; }
}

/** Plays coordinate moves from a starting position, checking each one, and records the public facts of every move. */
export function replayMoves(startingFen: string, coordinates: readonly string[]): readonly ReplayMove[] {
  let position = parsePosition(startingFen);
  const moves: ReplayMove[] = [];
  for (const [index, uci] of coordinates.entries()) {
    const move = legalMoves(position).find(candidate => coordinateText(candidate) === uci);
    if (!move) throw new ReplayMoveError(index, `Move ${index + 1} (${uci}) is not legal in that position.`);
    const next = applyCoordinateMove(position, move);
    moves.push(Object.freeze({
      uci: coordinateText(move), san: next.san, label: moveLabel(position, next.san),
      side: position.sideToMove === 'w' ? 'white' : 'black',
      fenBefore: position.fen, fenAfter: next.position.fen, capture: next.isCapture,
    }));
    position = next.position;
  }
  return Object.freeze(moves);
}

/** A replay built straight from chess facts, such as an imported PGN. */
export function buildReplay(input: Omit<GameReplay, 'moves'> & { readonly moves: readonly string[] }): GameReplay {
  return Object.freeze({
    gameId: input.gameId, scope: input.scope, lineId: input.lineId, startingFen: parsePosition(input.startingFen).fen,
    moves: replayMoves(input.startingFen, input.moves), result: Object.freeze({ ...input.result }),
    players: Object.freeze({ white: input.players.white.slice(0, 100), black: input.players.black.slice(0, 100) }),
  });
}

/**
 * Copies only public chess facts. The game archive and provider traffic never enter a recap.
 *
 * A game still in progress is refused unless `allowUnfinished` is set, in which
 * case the replay ends on the current position without a result.
 */
export function captureReplay(checkpoint: Pick<GameCheckpointV1, 'gameId' | 'namespace' | 'rules' | 'archive' | 'extensions'> & { readonly result: GameResultV1 | RecapResult },
  players: GameReplay['players'], options: { readonly allowUnfinished?: boolean } = {}): GameReplay {
  if (checkpoint.result.kind !== 'final' && !options.allowUnfinished) throw new Error('Finish the game before making a video.');
  const source = checkpoint.extensions['hosted-replay']?.data;
  if (source && typeof source === 'object' && !Array.isArray(source) && source.complete === false) throw new Error('The full game history is unavailable. Reopen the complete game and retry.');
  if (source && typeof source === 'object' && !Array.isArray(source) && (source.resultKind === 'abort' || source.resultReason === 'abort')) throw new Error('A completed, scored game is needed for a video.');
  let result: RecapResult = { kind: 'unfinished' };
  if (checkpoint.result.kind === 'final') {
    let reason: RecapReason = checkpoint.result.reason;
    if (source && typeof source === 'object' && !Array.isArray(source)) {
      if (source.resultReason === 'abandonment') reason = 'abandonment';
      if (source.resultReason === 'opening_reply_timeout') reason = 'opening-reply-timeout';
    }
    result = { ...checkpoint.result, reason };
  }
  let position = parsePosition(checkpoint.rules.startingFen);
  const moves: ReplayMove[] = [];
  for (const saved of checkpoint.rules.moves) {
    const move = legalMoves(position).find(candidate => coordinateText(candidate) === saved.from + saved.to + (saved.promotion ?? ''));
    if (!move || saved.fenBefore !== position.fen) throw new Error('The game history is incomplete. Reopen the game and retry.');
    const next = applyCoordinateMove(position, move);
    if (next.position.fen !== saved.fenAfter || next.san !== saved.san) throw new Error('The game history could not be verified.');
    moves.push(Object.freeze({
      uci: coordinateText(move), san: next.san, label: moveLabel(position, next.san),
      side: position.sideToMove === 'w' ? 'white' : 'black',
      fenBefore: position.fen, fenAfter: next.position.fen, capture: next.isCapture,
    }));
    position = next.position;
  }
  if (position.fen !== checkpoint.rules.currentFen) throw new Error('The game history does not match the final board.');
  return Object.freeze({ gameId: checkpoint.gameId, scope: checkpoint.namespace.kind === 'guest' ? 'guest' : `account:${checkpoint.namespace.accountId}`, lineId: checkpoint.archive.currentLine.lineId,
    startingFen: checkpoint.rules.startingFen, moves: Object.freeze(moves), result: Object.freeze(result),
    players: Object.freeze({ white: players.white.slice(0, 100), black: players.black.slice(0, 100) }),
  });
}

/** An inexpensive deterministic seed for music; storage keys retain the full replay identity. */
export function replaySeed(text: string): number {
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  return seed >>> 0;
}
