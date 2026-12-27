import { parsePosition } from './position.js';

export interface Chess960Position {
  readonly index: number;
  readonly backRank: string;
  readonly fen: string;
  readonly standardCastling: boolean;
}

/**
 * Generates any of the 960 Scharnagl Chess960 back-rank placements (index 0–959).
 *
 * Uses orthodox FEN castling rights (`KQkq`) when king sits on e-file and rooks on a/h
 * (including standard chess index 518), and `-` otherwise so every generated FEN stays
 * 100% valid across orthodox rules, Stockfish, online authority, and AI models.
 */
export function chess960Position(index: number): Chess960Position {
  if (!Number.isInteger(index) || index < 0 || index > 959) {
    throw new RangeError('Chess960 index must be an integer between 0 and 959.');
  }
  const rank: (string | null)[] = Array.from({ length: 8 }, () => null);
  let n = index;

  // Light-squared bishop (files b, d, f, h -> indices 1, 3, 5, 7)
  const b1 = n % 4;
  n = Math.floor(n / 4);
  rank[b1 * 2 + 1] = 'b';

  // Dark-squared bishop (files a, c, e, g -> indices 0, 2, 4, 6)
  const b2 = n % 4;
  n = Math.floor(n / 4);
  rank[b2 * 2] = 'b';

  // Queen placed in one of the 6 remaining empty squares
  const q = n % 6;
  n = Math.floor(n / 6);
  placeInEmpty(rank, q, 'q');

  // Two knights placed in one of C(5, 2) = 10 pairs of remaining empty squares
  const knightPairs: readonly [number, number][] = [
    [0, 1], [0, 2], [0, 3], [0, 4],
    [1, 2], [1, 3], [1, 4],
    [2, 3], [2, 4],
    [3, 4],
  ];
  const [n1, n2] = knightPairs[n]!;
  placeInEmpty(rank, n2, 'n');
  placeInEmpty(rank, n1, 'n');

  // Remaining 3 empty squares hold Rook, King, Rook in order
  placeInEmpty(rank, 0, 'r');
  placeInEmpty(rank, 0, 'k');
  placeInEmpty(rank, 0, 'r');

  const blackBack = rank.join('');
  const whiteBack = blackBack.toUpperCase();
  const standardCastling = blackBack[0] === 'r' && blackBack[4] === 'k' && blackBack[7] === 'r';
  const castling = standardCastling ? 'KQkq' : '-';
  const fen = parsePosition(`${blackBack}/pppppppp/8/8/8/8/PPPPPPPP/${whiteBack} w ${castling} - 0 1`).fen;

  return Object.freeze({ index, backRank: whiteBack, fen, standardCastling });
}

function placeInEmpty(rank: (string | null)[], emptyIndex: number, piece: string): void {
  let seen = 0;
  for (let i = 0; i < rank.length; i += 1) {
    if (rank[i] === null) {
      if (seen === emptyIndex) { rank[i] = piece; return; }
      seen += 1;
    }
  }
  throw new Error('No empty square available for Chess960 placement.');
}

/** Pick a random non-standard Freestyle 960 starting position (excluding standard 518 by default). */
export function randomChess960(allowStandard = false): Chess960Position {
  let index = Math.floor(Math.random() * 960);
  if (!allowStandard && index === 518) index = (index + 1) % 960;
  return chess960Position(index);
}

export interface PositionPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly fen: string;
}

/** Curated handicap odds and classic endgame study presets for quick setup. */
export const POSITION_PRESETS: readonly PositionPreset[] = Object.freeze([
  {
    id: 'knight-odds-black',
    label: 'Knight odds (Black -N)',
    description: 'Black starts without the b8 knight.',
    fen: 'r1bqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
  {
    id: 'rook-odds-black',
    label: 'Rook odds (Black -R)',
    description: 'Black starts without the a8 rook.',
    fen: '1nbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQk - 0 1',
  },
  {
    id: 'queen-odds-black',
    label: 'Queen odds (Black -Q)',
    description: 'Black starts without the d8 queen.',
    fen: 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
  {
    id: 'lucena',
    label: 'Lucena endgame',
    description: 'Classic winning rook endgame technique for White.',
    fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
  },
  {
    id: 'philidor-endgame',
    label: 'Philidor defense endgame',
    description: 'Classic drawing rook endgame for Black.',
    fen: '4k3/8/4K3/4P3/8/8/r7/5R2 b - - 0 1',
  },
]);
