import { attacks } from 'chessops/attacks';
import { parseSquare, makeSquare } from 'chessops/util';
import type { Role } from 'chessops/types';
import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import { createChessPosition } from '../rules/chess-adapter.js';
import type { Position, Square } from '../rules/index.js';
import { coordinateText } from './replay.js';

const PIECE_VALUE: Readonly<Record<Role, number>> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 100,
};

const ROLE_NAME: Readonly<Record<Role, string>> = {
  pawn: 'pawn',
  knight: 'knight',
  bishop: 'bishop',
  rook: 'rook',
  queen: 'queen',
  king: 'king',
};

export interface MoveTacticalFacts {
  readonly movedRole: Role;
  readonly capturedRole: Role | null;
  readonly isCheck: boolean;
  readonly isCheckmate: boolean;
  readonly isPromotion: boolean;
  /** True when the move sacrifices a minor/major piece (leaves it capturable for net material loss). */
  readonly isSacrifice: boolean;
  readonly sacrificedPiece: string | null;
  /** True when the moved piece attacks >= 2 valuable/undefended targets (or King + piece). */
  readonly isFork: boolean;
  /** True when the played move creates an immediate checkmate-in-1 threat if opponent ignores it. */
  readonly createsMateThreat: boolean;
  /** Non-pawn piece left hanging (capturable for free or by a lower-value piece) after this move. */
  readonly hangingPiece: { readonly role: string; readonly square: string } | null;
  /** If the engine's best move was a winning capture of an undefended or higher-value piece. */
  readonly bestCapturesFreePiece: string | null;
  /** Whether the engine's best move itself is a sacrifice or fork (used for Chess.com's Tricky check). */
  readonly bestHasSameTactic: boolean;
}

function minAttackerValue(board: ReturnType<typeof createChessPosition>['board'], squareIdx: number, attackerColor: 'white' | 'black'): { count: number; minValue: number } {
  let count = 0;
  let minValue = Infinity;
  for (const sq of board[attackerColor]) {
    const piece = board.get(sq);
    if (!piece) continue;
    if (attacks(piece, sq, board.occupied).has(squareIdx)) {
      count += 1;
      const val = PIECE_VALUE[piece.role];
      if (val < minValue) minValue = val;
    }
  }
  return { count, minValue };
}

/** Check whether a specific square's piece of `ownerColor` can be captured profitably by the opponent. */
function isPieceEnPrise(positionAfter: Position, square: Square, ownerColor: 'white' | 'black'): boolean {
  const chess = createChessPosition(positionAfter);
  const sqIdx = parseSquare(square);
  const piece = chess.board.get(sqIdx);
  if (!piece || piece.color !== ownerColor || piece.role === 'king' || piece.role === 'pawn') return false;
  const enemy: 'white' | 'black' = ownerColor === 'white' ? 'black' : 'white';
  const pieceVal = PIECE_VALUE[piece.role];

  // Verify the enemy actually has a legal capture on this square (respects pins and checks).
  const enemyCaptures = legalMoves(positionAfter).filter(m => m.to === square);
  if (enemyCaptures.length === 0) return false;

  let lowestLegalAttacker = Infinity;
  for (const cap of enemyCaptures) {
    const attacker = chess.board.get(parseSquare(cap.from));
    if (attacker) lowestLegalAttacker = Math.min(lowestLegalAttacker, PIECE_VALUE[attacker.role]);
  }
  const defenders = minAttackerValue(chess.board, sqIdx, ownerColor);
  // Hanging if completely undefended OR attacked by a strictly lower-value piece (e.g. pawn attacks knight/rook, bishop attacks queen).
  if (defenders.count === 0) return true;
  if (lowestLegalAttacker < pieceVal) return true;
  // Also en prise if enemy has more attackers than we have defenders and cheapest attacker <= pieceVal.
  const attackers = minAttackerValue(chess.board, sqIdx, enemy);
  return attackers.count > defenders.count && lowestLegalAttacker <= pieceVal;
}

function detectsFork(positionAfter: Position, destSquare: Square, moverColor: 'white' | 'black'): boolean {
  const chess = createChessPosition(positionAfter);
  const destIdx = parseSquare(destSquare);
  const moved = chess.board.get(destIdx);
  if (!moved || moved.color !== moverColor) return false;
  const enemy: 'white' | 'black' = moverColor === 'white' ? 'black' : 'white';
  const movedVal = PIECE_VALUE[moved.role];
  const attackedMask = attacks(moved, destIdx, chess.board.occupied);

  let highTargets = 0;
  for (const sq of chess.board[enemy]) {
    if (!attackedMask.has(sq)) continue;
    const target = chess.board.get(sq);
    if (!target) continue;
    if (target.role === 'king') {
      highTargets += 1;
      continue;
    }
    if (target.role === 'pawn') continue;
    const targetVal = PIECE_VALUE[target.role];
    const enemyDefenders = minAttackerValue(chess.board, sq, enemy);
    if (targetVal > movedVal || enemyDefenders.count === 0) {
      highTargets += 1;
    }
  }
  return highTargets >= 2;
}

/** Check if the mover would have an immediate mate-in-1 if the opponent passed (ignoring en passant). */
function threatensMateInOne(positionAfter: Position): boolean {
  const parts = positionAfter.fen.split(' ');
  const flippedSide = parts[1] === 'w' ? 'b' : 'w';
  const passFen = `${parts[0]} ${flippedSide} ${parts[2]} - 0 ${parts[5] ?? '1'}`;
  try {
    const passed = parsePosition(passFen);
    // If mover's own king is somehow in check or position invalid, parsePosition throws.
    for (const move of legalMoves(passed)) {
      const next = applyCoordinateMove(passed, move);
      if (next.san.endsWith('#')) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function analyzeSingleMoveBasics(fenBefore: string, uci: string): {
  movedRole: Role;
  capturedRole: Role | null;
  isCheck: boolean;
  isCheckmate: boolean;
  isPromotion: boolean;
  isSacrifice: boolean;
  sacrificedPiece: string | null;
  isFork: boolean;
  createsMateThreat: boolean;
  hangingPiece: { role: string; square: string } | null;
} | null {
  try {
    const before = parsePosition(fenBefore);
    const moverColor: 'white' | 'black' = before.sideToMove === 'w' ? 'white' : 'black';
    const chessBefore = createChessPosition(before);
    const inCheckBefore = chessBefore.isCheck();
    const coord = legalMoves(before).find(c => coordinateText(c) === uci);
    if (!coord) return null;

    const movedBefore = chessBefore.board.get(parseSquare(coord.from));
    if (!movedBefore) return null;
    const capturedBefore = chessBefore.board.get(parseSquare(coord.to));
    const capturedVal = capturedBefore ? PIECE_VALUE[capturedBefore.role] : 0;
    const movedVal = PIECE_VALUE[movedBefore.role];

    const transition = applyCoordinateMove(before, coord);
    const after = transition.position;
    const isCheck = transition.san.includes('+') || transition.san.includes('#');
    const isCheckmate = transition.san.endsWith('#');
    const isPromotion = coord.promotion !== undefined;

    // Inspect all mover non-pawn pieces after the move for hanging / sacrifice status.
    const chessAfter = createChessPosition(after);
    let sacrificedPiece: string | null = null;
    let hangingPiece: { role: string; square: string } | null = null;

    // 1. Did the moved piece itself step into capture for a net material loss?
    if (movedBefore.role !== 'pawn' && movedBefore.role !== 'king' && !isCheckmate) {
      if (isPieceEnPrise(after, coord.to, moverColor) && movedVal > capturedVal) {
        sacrificedPiece = ROLE_NAME[movedBefore.role];
        hangingPiece = { role: ROLE_NAME[movedBefore.role], square: coord.to };
      }
    }

    // 2. Did the move intentionally leave another minor/major piece en prise (e.g., ignoring an attack to counterattack)?
    if (!isCheckmate) {
      for (const sqIdx of chessAfter.board[moverColor]) {
        const piece = chessAfter.board.get(sqIdx);
        if (!piece || piece.role === 'pawn' || piece.role === 'king') continue;
        const sq = makeSquare(sqIdx) as Square;
        if (sq === coord.to) continue;
        if (isPieceEnPrise(after, sq, moverColor)) {
          const val = PIECE_VALUE[piece.role];
          // Don't count as a fresh sacrifice if we already captured something at least as valuable.
          if (val > capturedVal && (!hangingPiece || val > PIECE_VALUE[hangingPiece.role as Role])) {
            hangingPiece = { role: ROLE_NAME[piece.role], square: sq };
          }
          if (!sacrificedPiece && val >= 3 && val > capturedVal) {
            sacrificedPiece = ROLE_NAME[piece.role];
          }
        }
      }
    }

    // Don't classify a forced escape from check or trivial pawn move as a piece sacrifice.
    const isSacrifice = sacrificedPiece !== null && !inCheckBefore && !isPromotion;
    const isFork = !isCheckmate && detectsFork(after, coord.to, moverColor);
    const createsMateThreat = !isCheckmate && threatensMateInOne(after);

    return {
      movedRole: movedBefore.role,
      capturedRole: capturedBefore?.role ?? null,
      isCheck,
      isCheckmate,
      isPromotion,
      isSacrifice,
      sacrificedPiece,
      isFork,
      createsMateThreat,
      hangingPiece,
    };
  } catch {
    return null;
  }
}

/** Extract tactical properties of the played move and compare with Stockfish's best move. */
export function analyzeMoveTactics(fenBefore: string, playedUci: string, bestUci: string): MoveTacticalFacts {
  const played = analyzeSingleMoveBasics(fenBefore, playedUci);
  const best = bestUci && bestUci !== playedUci ? analyzeSingleMoveBasics(fenBefore, bestUci) : played;

  let bestCapturesFreePiece: string | null = null;
  if (best && best.capturedRole && best.capturedRole !== 'pawn' && bestUci !== playedUci) {
    try {
      const before = parsePosition(fenBefore);
      const chessBefore = createChessPosition(before);
      const destSq = bestUci.slice(2, 4) as Square;
      const enemyColor: 'white' | 'black' = before.sideToMove === 'w' ? 'black' : 'white';
      const defenders = minAttackerValue(chessBefore.board, parseSquare(destSq), enemyColor);
      if (defenders.count === 0 || PIECE_VALUE[best.capturedRole] > PIECE_VALUE[best.movedRole]) {
        bestCapturesFreePiece = ROLE_NAME[best.capturedRole];
      }
    } catch { /* ignore */ }
  }

  const bestHasSameTactic = Boolean(
    best && played && (
      (played.isSacrifice && best.isSacrifice) ||
      (played.isFork && best.isFork) ||
      (played.createsMateThreat && best.createsMateThreat)
    ),
  );

  return {
    movedRole: played?.movedRole ?? 'pawn',
    capturedRole: played?.capturedRole ?? null,
    isCheck: played?.isCheck ?? false,
    isCheckmate: played?.isCheckmate ?? false,
    isPromotion: played?.isPromotion ?? false,
    isSacrifice: played?.isSacrifice ?? false,
    sacrificedPiece: played?.sacrificedPiece ?? null,
    isFork: played?.isFork ?? false,
    createsMateThreat: played?.createsMateThreat ?? false,
    hangingPiece: played?.hangingPiece ?? null,
    bestCapturesFreePiece,
    bestHasSameTactic,
  };
}
