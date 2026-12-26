import { applyCoordinateMove, parsePosition, sanToCoordinateMove } from '../rules/index.js';
import type { GameCheckpointV1, GameResultV1 } from '../storage/types.js';
import { coordinateText } from '../review/replay.js';
import type { GameReplay, RecapResult, ReplayMove } from '../review/replay.js';
import { detectOpening } from '../openings/index.js';

const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export interface PgnExportOptions {
  readonly event?: string;
  readonly site?: string;
  readonly date?: string;
  readonly round?: string;
  readonly white: string;
  readonly black: string;
  readonly startingFen: string;
  readonly moves: readonly { readonly san: string; readonly fenAfter?: string; readonly comment?: string }[];
  readonly result: '1-0' | '0-1' | '1/2-1/2' | '*';
  readonly termination?: string;
  readonly timeControl?: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

export function pgnResultToken(result: GameResultV1 | RecapResult): '1-0' | '0-1' | '1/2-1/2' | '*' {
  if (result.kind !== 'final') return '*';
  if (result.winner === 'white') return '1-0';
  if (result.winner === 'black') return '0-1';
  return '1/2-1/2';
}

function escapeHeaderValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeComment(text: string): string {
  return text.replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim();
}

function todayPgnDate(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

/** Serialize a game into standard 7-tag-roster PGN with optional ECO, custom FEN, and move comments. */
export function exportPgn(options: PgnExportOptions): string {
  const opening = detectOpening(options.moves, options.startingFen);
  const headers: [string, string][] = [
    ['Event', options.event ?? 'kamkm chess game'],
    ['Site', options.site ?? 'https://chess.khalil.mageed.net'],
    ['Date', options.date ?? todayPgnDate()],
    ['Round', options.round ?? '?'],
    ['White', options.white || 'White'],
    ['Black', options.black || 'Black'],
    ['Result', options.result],
  ];
  if (opening) {
    headers.push(['ECO', opening.eco]);
    headers.push(['Opening', opening.name]);
  }
  if (options.startingFen !== STANDARD_FEN) {
    headers.push(['SetUp', '1']);
    headers.push(['FEN', options.startingFen]);
  }
  if (options.timeControl) headers.push(['TimeControl', options.timeControl]);
  if (options.termination) headers.push(['Termination', options.termination]);
  if (options.extraHeaders) {
    for (const [key, value] of Object.entries(options.extraHeaders)) {
      if (value.trim()) headers.push([key, value]);
    }
  }
  const headerLines = headers.map(([k, v]) => `[${k} "${escapeHeaderValue(v)}"]`);

  const startPos = parsePosition(options.startingFen);
  let fullmove = Number(startPos.fullmoveNumber);
  let whiteToMove = startPos.sideToMove === 'w';
  const tokens: string[] = [];
  for (let i = 0; i < options.moves.length; i += 1) {
    const move = options.moves[i]!;
    if (whiteToMove) {
      tokens.push(`${fullmove}. ${move.san}`);
    } else if (i === 0 || (options.moves[i - 1]?.comment && options.moves[i - 1]!.comment!.trim().length > 0)) {
      tokens.push(`${fullmove}... ${move.san}`);
    } else {
      tokens.push(move.san);
    }
    if (move.comment && move.comment.trim().length > 0) {
      tokens.push(`{${sanitizeComment(move.comment)}}`);
    }
    if (!whiteToMove) fullmove += 1;
    whiteToMove = !whiteToMove;
  }
  tokens.push(options.result);

  // Wrap movetext cleanly around 80 chars.
  const lines: string[] = [];
  let line = '';
  for (const token of tokens) {
    if (!line) line = token;
    else if (line.length + 1 + token.length <= 80) line += ` ${token}`;
    else { lines.push(line); line = token; }
  }
  if (line) lines.push(line);

  return `${headerLines.join('\n')}\n\n${lines.join('\n')}\n`;
}

export function exportCheckpointPgn(
  checkpoint: Pick<GameCheckpointV1, 'rules' | 'clocks' | 'result'>,
  players: { readonly white: string; readonly black: string },
  moveComments?: ReadonlyMap<number, string>,
): string {
  const tc = checkpoint.clocks.timeControl;
  const timeControl = `${Math.round(tc.startingTimeMs / 1000)}+${Math.round(tc.incrementMs / 1000)}`;
  const termination = checkpoint.result.kind === 'final' ? checkpoint.result.reason : undefined;
  return exportPgn({
    white: players.white,
    black: players.black,
    startingFen: checkpoint.rules.startingFen,
    moves: checkpoint.rules.moves.map((move, index) => {
      const comment = moveComments?.get(index + 1);
      return comment ? { san: move.san, fenAfter: move.fenAfter, comment } : { san: move.san, fenAfter: move.fenAfter };
    }),
    result: pgnResultToken(checkpoint.result),
    timeControl,
    ...(termination ? { termination } : {}),
  });
}

export function exportReplayPgn(replay: GameReplay, moveComments?: ReadonlyMap<number, string>): string {
  return exportPgn({
    white: replay.players.white,
    black: replay.players.black,
    startingFen: replay.startingFen,
    moves: replay.moves.map((move, index) => {
      const comment = moveComments?.get(index + 1);
      return comment ? { san: move.san, fenAfter: move.fenAfter, comment } : { san: move.san, fenAfter: move.fenAfter };
    }),
    result: pgnResultToken(replay.result),
    termination: replay.result.reason,
  });
}

export interface ParsedPgnGame {
  readonly headers: Readonly<Record<string, string>>;
  readonly white: string;
  readonly black: string;
  readonly startingFen: string;
  readonly finalFen: string;
  readonly moves: readonly ReplayMove[];
  readonly resultToken: '1-0' | '0-1' | '1/2-1/2' | '*';
  readonly replay: GameReplay;
}

/** Strip PGN brace comments, semicolon line comments, RAV parentheses variations, and NAGs ($1..$255). */
function stripAnnotations(movetext: string): string {
  let out = '';
  let inBrace = false;
  let parenDepth = 0;
  let inSemicolon = false;
  for (let i = 0; i < movetext.length; i += 1) {
    const ch = movetext[i]!;
    if (inSemicolon) {
      if (ch === '\n') { inSemicolon = false; out += '\n'; }
      continue;
    }
    if (inBrace) {
      if (ch === '}') { inBrace = false; out += ' '; }
      continue;
    }
    if (ch === '{') { inBrace = true; continue; }
    if (ch === ';') { inSemicolon = true; continue; }
    if (ch === '(') { parenDepth += 1; continue; }
    if (ch === ')') { if (parenDepth > 0) parenDepth -= 1; out += ' '; continue; }
    if (parenDepth === 0) out += ch;
  }
  return out.replace(/\$\d+/g, ' ');
}

function normalizeSanToken(token: string): string {
  // Strip trailing chess.com/lichess annotation glyphs like !, ?, !!, ?!, !?, ?? and normalize 0-0 to O-O.
  const trimmed = token.replace(/[!?]+$/g, '');
  if (/^0-0-0([+#]?)$/.test(trimmed)) return trimmed.replace(/^0-0-0/, 'O-O-O');
  if (/^0-0([+#]?)$/.test(trimmed)) return trimmed.replace(/^0-0/, 'O-O');
  return trimmed;
}

/** Parse one PGN game string (including Lichess/Chess.com exports) into verified moves and a reviewable GameReplay. */
export function parsePgn(raw: string): ParsedPgnGame {
  const input = raw.replace(/^\uFEFF/, '').trim();
  if (!input) throw new Error('Paste a PGN game first.');

  const headers: Record<string, string> = {};
  const lines = input.split(/\r?\n/);
  const moveLines: string[] = [];
  let inMovetext = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = !inMovetext ? /^\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]$/.exec(trimmed) : null;
    if (headerMatch) {
      headers[headerMatch[1]!] = headerMatch[2]!.replace(/\\(["\\])/g, '$1');
    } else if (trimmed.length > 0) {
      inMovetext = true;
      moveLines.push(line);
    }
  }

  const startingFen = headers.FEN ? parsePosition(headers.FEN).fen : STANDARD_FEN;
  const cleaned = stripAnnotations(moveLines.join('\n'));
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);

  let resultToken: '1-0' | '0-1' | '1/2-1/2' | '*' =
    headers.Result === '1-0' || headers.Result === '0-1' || headers.Result === '1/2-1/2' ? headers.Result : '*';

  let position = parsePosition(startingFen);
  const moves: ReplayMove[] = [];

  for (const rawToken of rawTokens) {
    if (rawToken === '1-0' || rawToken === '0-1' || rawToken === '1/2-1/2' || rawToken === '*') {
      resultToken = rawToken;
      break;
    }
    // Skip move numbers like "1.", "12...", or embedded "1.e4" -> handle embedded prefix cleanly.
    const withoutNumber = rawToken.replace(/^\d+\.+/, '');
    if (!withoutNumber) continue;
    const candidateSan = normalizeSanToken(withoutNumber);
    const coord = sanToCoordinateMove(position, candidateSan);
    if (!coord) {
      throw new Error(`Invalid or illegal move "${rawToken}" at move ${moves.length + 1}.`);
    }
    const next = applyCoordinateMove(position, coord);
    moves.push(Object.freeze({
      uci: coordinateText(coord),
      san: next.san,
      label: `${position.fullmoveNumber}${position.sideToMove === 'w' ? '.' : '...'}${next.san}`,
      side: position.sideToMove === 'w' ? 'white' : 'black',
      fenBefore: position.fen,
      fenAfter: next.position.fen,
      capture: next.isCapture,
    }));
    position = next.position;
  }

  if (moves.length === 0 && startingFen === STANDARD_FEN) {
    throw new Error('No chess moves were found in the PGN.');
  }

  const white = (headers.White || 'White').slice(0, 100);
  const black = (headers.Black || 'Black').slice(0, 100);
  const lastSan = moves.at(-1)?.san ?? '';
  const winner: 'white' | 'black' | 'draw' = resultToken === '1-0' ? 'white' : resultToken === '0-1' ? 'black' : 'draw';
  const reason: RecapResult['reason'] = lastSan.endsWith('#')
    ? 'checkmate'
    : winner === 'draw'
      ? 'draw-agreement'
      : 'resignation';

  const replay: GameReplay = Object.freeze({
    gameId: `pgn-${hashString(`${startingFen}|${moves.map(m => m.uci).join(' ')}`)}`,
    scope: 'pgn-import',
    lineId: 'pgn-main',
    startingFen,
    moves: Object.freeze(moves),
    result: Object.freeze({
      kind: 'final',
      winner,
      reason,
      decidedAtMs: Date.now(),
      eventId: 'pgn-import',
    }),
    players: Object.freeze({ white, black }),
  });

  return {
    headers: Object.freeze(headers),
    white,
    black,
    startingFen,
    finalFen: position.fen,
    moves: replay.moves,
    resultToken,
    replay,
  };
}

function hashString(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
