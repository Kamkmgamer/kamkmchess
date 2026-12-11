import type { OnlineMatchView } from '../online/updates.js';
import type { ResultKind, ResultReason } from '../online/contracts.js';
import type { OnlinePublicReplay } from '../online/history.js';
import { applyCoordinateMove, parsePosition } from '../rules/index.js';
import type { Square } from '../rules/index.js';
import { captureReplay } from './replay.js';
import type { GameReplay, RecapReason } from './replay.js';

const REASONS: Record<Exclude<ResultReason, 'abort'>, RecapReason> = {
  checkmate: 'checkmate', resignation: 'resignation', timeout: 'timeout', abandonment: 'abandonment',
  stalemate: 'stalemate', repetition: 'threefold-repetition', fifty_move: 'fifty-move-rule',
  insufficient_material: 'dead-position', agreement: 'draw-agreement', opening_reply_timeout: 'opening-reply-timeout', illegal_move: 'illegal-move',
};

/** The public chess data of a finished match that a replay is made from. */
export type OnlineReplaySource = Pick<OnlineMatchView, 'matchId' | 'startingFen' | 'positionFen' | 'result'> & {
  readonly moves: readonly Pick<OnlineMatchView['moves'][number], 'version' | 'uci' | 'san' | 'resultingFen'>[];
  readonly seats: readonly Pick<OnlineMatchView['seats'][number], 'seat' | 'publicLabel' | 'control'>[];
};

/** Maps public chess data only. Match participants and credential references are excluded. */
export function captureOnlineReplay(view: OnlineReplaySource, scope: string): GameReplay {
  if (!view.result || view.result.kind === 'abort' || view.result.reason === 'abort') throw new Error('A completed, scored game is needed for a video.');
  const position = parsePosition(view.positionFen);
  const winner = view.result.kind === 'draw' ? 'draw' : view.result.winner;
  if (!winner) throw new Error('This game has no final winner.');
  let previous = view.startingFen;
  const moves = view.moves.map((move, index) => {
    const saved = { moveId: `online-${index}`, eventId: `online-${move.version}`, from: move.uci.slice(0, 2), to: move.uci.slice(2, 4),
      promotion: move.uci.slice(4) || null, san: move.san, fenBefore: previous, fenAfter: move.resultingFen };
    previous = move.resultingFen; return saved;
  });
  const label = (side: 'white' | 'black') => {
    const seat = view.seats.find(candidate => candidate.seat === side);
    const name = seat?.publicLabel ?? (side === 'white' ? 'White' : 'Black');
    if (!seat || seat.control.kind === 'human') return name;
    const controller = seat.control.kind === 'engine' ? 'engine' : 'agent';
    const model = seat.control.modelLabel;
    // A seat named after its own model, like the browser engine, is not
    // named twice.
    const bare = (model ?? '').replace(/\s*\(browser\)\s*$/i, '').trim().toLowerCase();
    const repeats = bare.length > 0 && (bare.startsWith(name.toLowerCase()) || name.toLowerCase().startsWith(bare));
    return model && !repeats ? `${name} (${controller}: ${model})` : `${name} (${controller})`;
  };
  const replay = captureReplay({
    gameId: view.matchId, namespace: { kind: 'guest' }, extensions: {},
    archive: { egressStatus: 'eligible', currentLine: { lineId: 'online', eventIds: [] }, discardedLines: [] },
    rules: { variant: 'orthodox', startingFen: view.startingFen, currentFen: view.positionFen, moves,
      sideToMove: position.sideToMove === 'w' ? 'white' : 'black', castlingRights: position.castlingRights,
      enPassantSquare: position.enPassantSquare, halfmoveClock: position.halfmoveClock, fullmoveNumber: position.fullmoveNumber,
      repetitionLedger: { version: 1, positions: [] } },
    result: { kind: 'final', winner, reason: REASONS[view.result.reason], eventId: 'online-final', decidedAtMs: 0 },
  }, { white: label('white'), black: label('black') });
  return Object.freeze({ ...replay, scope: `online:${scope}` });
}

const RESULT_KINDS: readonly ResultKind[] = ['win', 'draw', 'abort'];
const RESULT_REASONS: readonly ResultReason[] = ['checkmate', 'resignation', 'timeout', 'abandonment', 'stalemate', 'repetition',
  'fifty_move', 'insufficient_material', 'agreement', 'opening_reply_timeout', 'illegal_move', 'abort'];

/**
 * Turns a published replay into a game the review and the video can open.
 *
 * The public replay carries the accepted moves without their positions, so
 * the moves are played again from the starting position with the page's own
 * rules. A replay whose moves do not replay is refused instead of guessed.
 */
export function capturePublicOnlineReplay(replay: OnlinePublicReplay): GameReplay {
  const kind = RESULT_KINDS.find(candidate => candidate === replay.result.kind);
  const reason = RESULT_REASONS.find(candidate => candidate === replay.result.reason);
  if (!kind || !reason) throw new Error('This game has no result the review can read.');
  let position = parsePosition(replay.startingFen);
  const moves = replay.moves.map(move => {
    const uci = move.uci;
    const transition = applyCoordinateMove(position, {
      from: uci.slice(0, 2) as Square, to: uci.slice(2, 4) as Square,
      ...(uci.length > 4 ? { promotion: uci.slice(4, 5) as 'q' | 'r' | 'b' | 'n' } : {}),
    });
    position = transition.position;
    return { version: move.version, seat: move.seat, uci, san: move.san, resultingFen: position.fen };
  });
  const seats = replay.participants.map(participant => ({
    seat: participant.seat,
    publicLabel: participant.publicLabel,
    control: { kind: participant.control.kind, ...(participant.control.modelLabel ? { modelLabel: participant.control.modelLabel } : {}) },
  }));
  return captureOnlineReplay({
    matchId: replay.matchId,
    startingFen: replay.startingFen,
    positionFen: position.fen,
    moves,
    result: { kind, winner: replay.result.winner, reason },
    seats,
  }, 'public');
}
