import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Looks up a public Chess.com game by its link and returns its PGN.
 *
 * Chess.com's game lookup sends no CORS headers, so the browser cannot ask it
 * directly. This function contacts only www.chess.com and api.chess.com, at
 * fixed paths built from a numeric game ID and the usernames Chess.com itself
 * returned. It stores nothing and forwards no cookies or credentials.
 */
const USER_AGENT = 'kamkm-chess-game-import/1.0';
const TIMEOUT_MS = 15_000;
const MAX_ARCHIVE_BYTES = 30_000_000;

interface ImportOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

class ImportError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function reply(response: ServerResponse, status: number, body: unknown, cache = 'no-store'): void {
  if (response.headersSent) { response.destroy(); return; }
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': cache, 'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify(body));
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const USERNAME = /^[A-Za-z0-9_-]{2,50}$/;

export function createGameImport(options: ImportOptions = {}) {
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const get = async (url: string): Promise<Response> => {
    try {
      return await fetcher(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new ImportError(502, 'Chess.com could not be reached. Retry, or paste the PGN.');
    }
  };
  const json = async (response: Response, limit: number): Promise<unknown> => {
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > limit) throw new ImportError(502, 'Chess.com returned too much data. Paste the PGN instead.');
    const text = await response.text();
    if (text.length > limit) throw new ImportError(502, 'Chess.com returned too much data. Paste the PGN instead.');
    try { return JSON.parse(text); } catch { throw new ImportError(502, 'Chess.com returned an unreadable answer. Retry, or paste the PGN.'); }
  };
  const statusError = (status: number): ImportError => status === 404
    ? new ImportError(404, 'Chess.com could not find that game. Check that it is public.')
    : status === 429 ? new ImportError(429, 'Chess.com is limiting requests. Wait a minute and retry.')
      : new ImportError(502, 'Chess.com did not return the game. Retry, or paste the PGN.');

  return async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
    if (incoming.method !== 'GET') { reply(outgoing, 405, { error: { message: 'Use GET for game imports.' } }); return; }
    const site = incoming.headers['sec-fetch-site'];
    const origin = incoming.headers.origin;
    let sameOrigin = !origin;
    try { if (origin) sameOrigin = new URL(origin).host === incoming.headers.host; } catch { sameOrigin = false; }
    if (!sameOrigin || (site && site !== 'same-origin' && site !== 'none')) {
      reply(outgoing, 403, { error: { message: 'Cross-origin import requests are not allowed.' } }); return;
    }
    try {
      const query = new URL(incoming.url ?? '/', 'http://localhost').searchParams;
      const kind = query.get('kind');
      const id = query.get('id') ?? '';
      if (query.get('site') !== 'chess.com' || (kind !== 'live' && kind !== 'daily') || !/^\d{1,20}$/.test(id)) {
        throw new ImportError(400, 'That is not a Chess.com game link.');
      }
      const lookup = await get(`https://www.chess.com/callback/${kind}/game/${id}`);
      if (!lookup.ok) throw statusError(lookup.status);
      const game = record(record(await json(lookup, 2_000_000))?.game);
      const headers = record(game?.pgnHeaders);
      if (!game || !headers) throw new ImportError(502, 'Chess.com returned an unreadable answer. Retry, or paste the PGN.');
      if (game.isFinished === false) throw new ImportError(409, 'Chess.com shares a game once it ends. Paste its PGN from Share to import it now.');
      const players = [headers.White, headers.Black].filter((name): name is string => typeof name === 'string' && USERNAME.test(name));
      const months = new Set<string>();
      const ended = typeof game.endTime === 'number' && Number.isFinite(game.endTime) ? new Date(game.endTime * 1000) : null;
      if (ended && !Number.isNaN(ended.getTime())) months.add(`${ended.getUTCFullYear()}/${String(ended.getUTCMonth() + 1).padStart(2, '0')}`);
      const started = typeof headers.Date === 'string' ? /^(\d{4})\.(\d{2})\.\d{2}$/.exec(headers.Date) : null;
      if (started) months.add(`${started[1]}/${started[2]}`);
      if (players.length === 0 || months.size === 0) throw new ImportError(502, 'Chess.com did not say where the game is archived. Paste the PGN instead.');
      const suffix = `/game/${kind}/${id}`;
      for (const player of players) {
        for (const month of months) {
          const archive = await get(`https://api.chess.com/pub/player/${encodeURIComponent(player.toLowerCase())}/games/${month}`);
          if (archive.status === 404) continue;
          if (!archive.ok) throw statusError(archive.status);
          const games = record(await json(archive, MAX_ARCHIVE_BYTES))?.games;
          if (!Array.isArray(games)) continue;
          const match = games.map(record).find(entry => typeof entry?.url === 'string' && entry.url.endsWith(suffix));
          if (match && typeof match.pgn === 'string' && match.pgn.trim()) {
            reply(outgoing, 200, { pgn: match.pgn }, 'private, max-age=3600');
            return;
          }
        }
      }
      throw new ImportError(404, 'Chess.com has not archived that game yet. Retry in a minute, or paste the PGN.');
    } catch (error) {
      const failure = error instanceof ImportError ? error : new ImportError(502, 'The game could not be imported. Retry, or paste the PGN.');
      reply(outgoing, failure.status, { error: { message: failure.message } });
    }
  };
}
