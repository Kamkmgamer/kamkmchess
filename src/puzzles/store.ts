import type { GameReview } from '../review/review.js';

export interface ChessPuzzle {
  readonly id: string;
  readonly fen: string;
  /** UCI move the opponent just played (optional visual cue on board). */
  readonly setupMove?: string;
  /** Solution sequence in UCI coordinates (alternating player move, opponent reply, ...). */
  readonly solution: readonly string[];
  readonly solutionSan: string;
  readonly sideToMove: 'white' | 'black';
  readonly title: string;
  readonly source: 'blunder' | 'starter';
  readonly sourceGame?: string;
  readonly createdAtMs: number;
  readonly attempts: number;
  readonly solvedCount: number;
  readonly nextDueMs: number;
}

const STORAGE_KEY = 'kamkmchess.puzzles.v1';

/** Built-in classic tactical puzzles so players can train immediately before reviewing games. */
export const STARTER_PUZZLES: readonly ChessPuzzle[] = Object.freeze([
  {
    id: 'starter-back-rank-1',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1',
    solution: ['d1d8'],
    solutionSan: 'Rd8#',
    sideToMove: 'white',
    title: 'Back-rank checkmate',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-knight-fork-1',
    fen: 'r3k3/ppp2ppp/8/3N4/8/8/PPP2PPP/4K3 w q - 0 1',
    solution: ['d5c7'],
    solutionSan: 'Nxc7+',
    sideToMove: 'white',
    title: 'Royal fork on c7',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-smothered-1',
    fen: '6rk/5Npp/8/8/8/8/6PP/6K1 w - - 0 1',
    solution: ['f7h6'],
    solutionSan: 'Nh6',
    sideToMove: 'white',
    title: 'Mate threat & knight jump',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-queen-mate-1',
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
    solution: ['h5f7'],
    solutionSan: 'Qxf7#',
    sideToMove: 'white',
    title: "Scholar's Mate finish",
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-skewer-1',
    fen: '4k3/8/8/8/8/8/4q3/R3K3 b - - 0 1',
    solution: ['e2a2'],
    solutionSan: 'Qa2',
    sideToMove: 'black',
    title: 'Win the corner rook',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-anastasia-1',
    fen: '5rk1/1b3ppp/8/4N3/8/8/5PPP/4R1K1 w - - 0 1',
    solution: ['e5d7'],
    solutionSan: 'Nd7',
    sideToMove: 'white',
    title: 'Knight attack on the rook',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-promotion-1',
    fen: '8/4P1k1/8/8/8/8/6K1/8 w - - 0 1',
    solution: ['e7e8q'],
    solutionSan: 'e8=Q',
    sideToMove: 'white',
    title: 'Promote with tempo',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
  {
    id: 'starter-pin-win-1',
    fen: '4k3/4r3/8/8/2B5/8/8/4K2R w - - 0 1',
    solution: ['c4e2'],
    solutionSan: 'Be2',
    sideToMove: 'white',
    title: 'Block check & keep control',
    source: 'starter',
    createdAtMs: 0,
    attempts: 0,
    solvedCount: 0,
    nextDueMs: 0,
  },
]);

function readStorage(storage?: Pick<Storage, 'getItem'>): ChessPuzzle[] {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    const raw = target?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ChessPuzzle =>
      typeof item === 'object' && item !== null &&
      typeof (item as ChessPuzzle).id === 'string' &&
      typeof (item as ChessPuzzle).fen === 'string' &&
      Array.isArray((item as ChessPuzzle).solution) &&
      (item as ChessPuzzle).solution.length > 0);
  } catch {
    return [];
  }
}

function writeStorage(puzzles: readonly ChessPuzzle[], storage?: Pick<Storage, 'setItem'>): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    target?.setItem(STORAGE_KEY, JSON.stringify(puzzles.slice(0, 200)));
  } catch { /* Private browsing or quota full: keep in memory only. */ }
}

/** List all personal blunder puzzles followed by starter puzzles, ordered with due puzzles first. */
export function listPuzzles(now = Date.now(), storage?: Pick<Storage, 'getItem'>): readonly ChessPuzzle[] {
  const saved = readStorage(storage);
  const byId = new Map<string, ChessPuzzle>();
  for (const starter of STARTER_PUZZLES) byId.set(starter.id, starter);
  for (const custom of saved) byId.set(custom.id, custom);
  const all = [...byId.values()];
  return all.sort((a, b) => {
    const aDue = a.nextDueMs <= now ? 0 : 1;
    const bDue = b.nextDueMs <= now ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    if (a.source !== b.source) return a.source === 'blunder' ? -1 : 1;
    return b.createdAtMs - a.createdAtMs;
  });
}

/** Extract mistake & blunder positions from a completed GameReview and store them for training. */
export function saveBlundersFromReview(
  review: GameReview,
  now = Date.now(),
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): number {
  const existing = readStorage(storage);
  const existingIds = new Set(existing.map(item => item.id));
  const added: ChessPuzzle[] = [];

  for (let i = 0; i < review.moves.length; i += 1) {
    const move = review.moves[i]!;
    if (move.grade !== 'blunder' && move.grade !== 'mistake' && move.grade !== 'miss') continue;
    if (!move.bestMove || move.bestMove === move.uci) continue;
    const id = `blunder:${review.replay.gameId}:${move.ply}`;
    if (existingIds.has(id)) continue;
    const previous = i > 0 ? review.moves[i - 1] : undefined;
    const solution = (move.bestLine && move.bestLine.length > 0 ? move.bestLine.slice(0, 3) : [move.bestMove]);
    added.push({
      id,
      fen: move.fenBefore,
      ...(previous ? { setupMove: previous.uci } : {}),
      solution,
      solutionSan: move.bestSan || move.bestMove,
      sideToMove: move.side,
      title: `Fix ${move.label} (${move.grade})`,
      source: 'blunder',
      sourceGame: `${review.replay.players.white} vs ${review.replay.players.black}`,
      createdAtMs: now,
      attempts: 0,
      solvedCount: 0,
      nextDueMs: now,
    });
    existingIds.add(id);
  }

  if (added.length > 0) {
    writeStorage([...added, ...existing], storage);
  }
  return added.length;
}

/** Update spaced-repetition scheduling after a puzzle attempt. */
export function recordPuzzleResult(
  puzzleId: string,
  solved: boolean,
  now = Date.now(),
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): ChessPuzzle | null {
  const existing = readStorage(storage);
  const current = existing.find(item => item.id === puzzleId)
    ?? STARTER_PUZZLES.find(item => item.id === puzzleId);
  if (!current) return null;

  const solvedCount = solved ? current.solvedCount + 1 : 0;
  // Spaced repetition intervals: failed -> 5 min; solved -> 1d, 3d, 7d, 14d, 30d.
  const days = [1, 3, 7, 14, 30];
  const intervalMs = solved
    ? (days[Math.min(solvedCount - 1, days.length - 1)] ?? 30) * 86_400_000
    : 5 * 60_000;

  const updated: ChessPuzzle = {
    ...current,
    attempts: current.attempts + 1,
    solvedCount,
    nextDueMs: now + intervalMs,
  };
  const next = [updated, ...existing.filter(item => item.id !== puzzleId)];
  writeStorage(next, storage);
  return updated;
}

export function deletePuzzle(puzzleId: string, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  const existing = readStorage(storage);
  writeStorage(existing.filter(item => item.id !== puzzleId), storage);
}
