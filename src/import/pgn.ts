import { parsePgn } from 'chessops/pgn';
import type { Game, PgnNodeData } from 'chessops/pgn';
import { applyCoordinateMove, createRepetitionLedger, observeEndingFacts, parsePosition, recordPosition, sanToCoordinateMove } from '../rules/index.js';
import type { Position } from '../rules/index.js';
import { coordinateText, moveLabel, replaySeed } from '../review/replay.js';
import type { RecapReason, RecapResult, ReplayMove } from '../review/replay.js';

export const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
/** Generous for any real game, and small enough to keep a pasted file from stalling the page. */
export const MAX_IMPORT_PLIES = 1_000;
export const MAX_PGN_BYTES = 2_000_000;
const MAX_GAMES = 200;

export type ImportSource = 'pgn' | 'lichess' | 'chess.com';

/** A game read from a PGN record and checked move by move with the page's own rules. */
export interface ImportedGame {
  /** Stable for the same record, so reopening an import reuses its saved review. */
  readonly id: string;
  readonly source: ImportSource;
  readonly startingFen: string;
  readonly moves: readonly ReplayMove[];
  readonly players: { readonly white: string; readonly black: string };
  readonly result: RecapResult;
  /** Short public facts from the record's tags, for the picker and the summary. */
  readonly event: string | null;
  readonly date: string | null;
  /** Set when the record continued past an unreadable or illegal move; the moves stop before it. */
  readonly warning: string | null;
}

export class PgnImportError extends Error {
  constructor(message: string) { super(message); this.name = 'PgnImportError'; }
}

function tag(headers: Map<string, string>, name: string): string | null {
  const value = headers.get(name)?.trim();
  return value && value !== '?' && value !== '-' && !/^\?+([.]\?+)*$/.test(value) ? value.slice(0, 120) : null;
}

const STANDARD_VARIANTS = new Set(['', 'standard', 'chess', 'from position', 'normal']);

/** The reason a record's Termination tag gives, in the forms Lichess and Chess.com write. */
function terminationReason(termination: string, draw: boolean, names: readonly string[]): RecapReason | null {
  // Chess.com names the winner ("Hikaru won by resignation"); a name must not read as a cause.
  let text = termination;
  for (const name of names) if (name) text = text.split(name).join(' ');
  text = text.toLowerCase();
  if (/time forfeit|on time|timeout|time vs/.test(text)) return draw ? 'dead-position' : 'timeout';
  if (/abandon/.test(text)) return 'abandonment';
  if (/checkmate/.test(text)) return 'checkmate';
  if (/resign/.test(text)) return 'resignation';
  if (/stalemate/.test(text)) return 'stalemate';
  if (/repetition/.test(text)) return 'threefold-repetition';
  if (/50|fifty/.test(text)) return 'fifty-move-rule';
  if (/insufficient/.test(text)) return 'dead-position';
  if (/agree/.test(text)) return 'draw-agreement';
  if (/rules infraction|illegal/.test(text)) return draw ? null : 'illegal-move';
  return null;
}

/**
 * The record's result. The board decides where it can: a final checkmate or
 * stalemate, a third repetition or the fifty-move rule. Otherwise the tags
 * decide, and a result without a stated cause is kept with an unknown reason.
 */
export function importedResult(headers: Map<string, string>, finalPosition: Position, ledger: ReturnType<typeof createRepetitionLedger>, complete: boolean): RecapResult {
  const facts = observeEndingFacts(finalPosition, ledger);
  if (complete && facts.checkmate) return { kind: 'final', winner: finalPosition.sideToMove === 'w' ? 'black' : 'white', reason: 'checkmate' };
  if (complete && facts.stalemate) return { kind: 'final', winner: 'draw', reason: 'stalemate' };
  const raw = (headers.get('Result') ?? '*').trim();
  const winner = raw === '1-0' ? 'white' : raw === '0-1' ? 'black' : raw === '1/2-1/2' || raw === '½-½' ? 'draw' : null;
  if (!complete || winner === null) return { kind: 'unfinished' };
  const termination = headers.get('Termination');
  const names = [headers.get('White') ?? '', headers.get('Black') ?? ''].map(name => name.trim()).filter(name => name.length > 1);
  const stated = termination ? terminationReason(termination, winner === 'draw', names) : null;
  if (stated && (stated !== 'checkmate' || facts.checkmate) && (stated !== 'stalemate' || facts.stalemate)) {
    if (winner === 'draw' && ['stalemate', 'threefold-repetition', 'fifty-move-rule', 'dead-position', 'draw-agreement'].includes(stated)) return { kind: 'final', winner, reason: stated };
    if (winner !== 'draw' && ['resignation', 'timeout', 'abandonment', 'illegal-move'].includes(stated)) return { kind: 'final', winner, reason: stated };
  }
  if (winner === 'draw') {
    if (facts.thirdRepetition) return { kind: 'final', winner, reason: 'threefold-repetition' };
    if (facts.hundredHalfmoves) return { kind: 'final', winner, reason: 'fifty-move-rule' };
    if (facts.insufficientMaterial) return { kind: 'final', winner, reason: 'dead-position' };
  }
  return { kind: 'final', winner, reason: 'unknown' };
}

function readGame(game: Game<PgnNodeData>, source: ImportSource): ImportedGame {
  const variant = (game.headers.get('Variant') ?? '').trim().toLowerCase();
  if (!STANDARD_VARIANTS.has(variant)) throw new PgnImportError(`Only standard chess can be imported, not ${game.headers.get('Variant')}.`);
  const fenTag = tag(game.headers, 'FEN');
  let position: Position;
  try { position = parsePosition(fenTag ?? STANDARD_FEN); }
  catch { throw new PgnImportError('The record starts from a position this page cannot read.'); }
  const startingFen = position.fen;
  let ledger = createRepetitionLedger(position);
  const moves: ReplayMove[] = [];
  let warning: string | null = null;
  for (const node of game.moves.mainline()) {
    if (moves.length >= MAX_IMPORT_PLIES) { warning = `Only the first ${MAX_IMPORT_PLIES} moves were imported.`; break; }
    const coordinate = sanToCoordinateMove(position, node.san);
    if (!coordinate) {
      warning = `${moveLabel(position, node.san)} is not a legal move, so the game stops before it.`;
      break;
    }
    const next = applyCoordinateMove(position, coordinate);
    moves.push(Object.freeze({
      uci: coordinateText(coordinate), san: next.san, label: moveLabel(position, next.san),
      side: position.sideToMove === 'w' ? 'white' : 'black', fenBefore: position.fen, fenAfter: next.position.fen, capture: next.isCapture,
    }));
    position = next.position;
    ledger = recordPosition(ledger, position);
  }
  const result = importedResult(game.headers, position, ledger, warning === null);
  const white = tag(game.headers, 'White') ?? 'White';
  const black = tag(game.headers, 'Black') ?? 'Black';
  const date = tag(game.headers, 'UTCDate') ?? tag(game.headers, 'Date');
  const identity = JSON.stringify([startingFen, moves.map(move => move.uci), white, black, date]);
  return Object.freeze({
    id: `import-${replaySeed(identity).toString(36)}-${replaySeed(identity.split('').reverse().join('')).toString(36)}`,
    source, startingFen, moves: Object.freeze(moves), players: Object.freeze({ white, black }), result: Object.freeze(result),
    event: tag(game.headers, 'Event'), date: date?.replace(/\./g, '-') ?? null, warning,
  });
}

/**
 * Reads every game in a PGN text. Games that cannot be read at all are
 * skipped; if none can be read the first problem is reported.
 */
export function importPgn(text: string, source: ImportSource = 'pgn'): readonly ImportedGame[] {
  if (new TextEncoder().encode(text).length > MAX_PGN_BYTES) throw new PgnImportError('That PGN is larger than 2 MB. Paste one game at a time.');
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw new PgnImportError('Paste a PGN or a game link first.');
  const parsed = parsePgn(trimmed).slice(0, MAX_GAMES);
  const games: ImportedGame[] = [];
  let firstProblem: string | null = null;
  for (const game of parsed) {
    try {
      const imported = readGame(game, source);
      // A stray header block or comment parses as an empty game; keep it only when it is the whole record.
      if (imported.moves.length === 0 && imported.warning === null && parsed.length > 1 && !tag(game.headers, 'FEN')) continue;
      games.push(imported);
    } catch (error) {
      firstProblem ??= error instanceof Error ? error.message : 'The game could not be read.';
    }
  }
  if (games.length === 0) throw new PgnImportError(firstProblem ?? 'No chess game was found in that text.');
  if (games.length === 1 && games[0]!.moves.length === 0 && games[0]!.warning !== null) throw new PgnImportError(games[0]!.warning);
  return Object.freeze(games);
}

/** A short line naming one game, for pickers and headings. */
export function describeImportedGame(game: ImportedGame): string {
  const result = game.result.kind === 'final' ? game.result.winner === 'draw' ? '½–½' : game.result.winner === 'white' ? '1–0' : '0–1' : null;
  return [`${game.players.white} vs ${game.players.black}`, result, game.date].filter(Boolean).join(' · ');
}
