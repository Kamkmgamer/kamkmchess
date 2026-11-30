/**
 * Game links the import screen understands, and how each one becomes PGN text.
 *
 * Lichess serves PGN with open CORS, so the browser asks it directly.
 * Chess.com's game lookup sends no CORS headers, so it goes through this
 * site's `/api/game-import`, which only ever contacts chess.com.
 */
export type GameLink =
  | { readonly site: 'lichess'; readonly kind: 'game'; readonly id: string }
  | { readonly site: 'lichess'; readonly kind: 'study'; readonly study: string; readonly chapter: string | null }
  | { readonly site: 'chess.com'; readonly kind: 'live' | 'daily'; readonly id: string };

export class GameLinkError extends Error {
  constructor(message: string) { super(message); this.name = 'GameLinkError'; }
}

const LICHESS_HOSTS = new Set(['lichess.org', 'www.lichess.org']);
const CHESS_COM_HOSTS = new Set(['chess.com', 'www.chess.com']);
/** Lichess pages whose names have the shape of a game ID. */
const LICHESS_PAGES = new Set(['analysis', 'training', 'practice', 'tutorial', 'streamer', 'calendar', 'settings', 'variants',
  'timeline', 'features', 'password', 'insights', 'resource', 'download']);

/** The game a link names, or null when the text is not a link to a supported game. */
export function parseGameLink(text: string): GameLink | null {
  const trimmed = text.trim();
  if (!/^(https?:\/\/)?(www\.)?(lichess\.org|chess\.com)\//i.test(trimmed) || /\s/.test(trimmed)) return null;
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  if (LICHESS_HOSTS.has(host)) {
    if (parts[0] === 'study' && parts[1] && /^[A-Za-z0-9]{8}$/.test(parts[1])) {
      const chapter = parts[2] && /^[A-Za-z0-9]{8}$/.test(parts[2]) ? parts[2] : null;
      return { site: 'lichess', kind: 'study', study: parts[1], chapter };
    }
    const candidate = parts[0] === 'embed' ? parts[1] === 'game' ? parts[2] : parts[1] : parts[0];
    // Game IDs are eight characters; a player's link appends four more.
    if (candidate && /^[A-Za-z0-9]{8}([A-Za-z0-9]{4})?$/.test(candidate) && !LICHESS_PAGES.has(candidate.toLowerCase())) {
      return { site: 'lichess', kind: 'game', id: candidate.slice(0, 8) };
    }
    return null;
  }
  if (CHESS_COM_HOSTS.has(host)) {
    // chess.com/game/live/123, /game/daily/123, /live/game/123, /daily/game/123, /analysis/game/live/123
    const index = parts.findIndex(part => part === 'live' || part === 'daily');
    const id = parts.slice(index + 1).find(part => /^\d{1,20}$/.test(part));
    if (index >= 0 && id && (parts.includes('game') || parts[0] === 'live' || parts[0] === 'daily')) {
      return { site: 'chess.com', kind: parts[index] as 'live' | 'daily', id };
    }
    return null;
  }
  return null;
}

function failure(status: number, site: string): GameLinkError {
  if (status === 404) return new GameLinkError(`${site} could not find that game. Check that it is public.`);
  if (status === 429) return new GameLinkError(`${site} is limiting requests. Wait a minute and retry.`);
  return new GameLinkError(`${site} did not return the game. Retry, or paste its PGN.`);
}

/** Fetches the PGN a game link names. */
export async function fetchLinkedPgn(link: GameLink, options: { fetch?: typeof fetch; signal?: AbortSignal; origin?: string } = {}): Promise<string> {
  const fetcher = options.fetch ?? fetch;
  const init: RequestInit = { credentials: 'omit', ...(options.signal ? { signal: options.signal } : {}) };
  let response: Response;
  try {
    if (link.site === 'lichess') {
      const url = link.kind === 'game'
        ? `https://lichess.org/game/export/${link.id}?clocks=false&evals=false&literate=false`
        : link.chapter ? `https://lichess.org/api/study/${link.study}/${link.chapter}.pgn?clocks=false&comments=false&variations=false`
          : `https://lichess.org/api/study/${link.study}.pgn?clocks=false&comments=false&variations=false`;
      response = await fetcher(url, { ...init, headers: { accept: 'application/x-chess-pgn' } });
    } else {
      const origin = (options.origin ?? window.location.origin).replace(/\/+$/, '');
      response = await fetcher(`${origin}/api/game-import?site=chess.com&kind=${link.kind}&id=${encodeURIComponent(link.id)}`, init);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new GameLinkError(`${link.site === 'lichess' ? 'Lichess' : 'Chess.com'} could not be reached. Check your connection, or paste the PGN.`);
  }
  const site = link.site === 'lichess' ? 'Lichess' : 'Chess.com';
  if (!response.ok) {
    if (link.site === 'chess.com') {
      // The import function explains what went wrong in a short JSON message.
      const body: unknown = await response.json().catch(() => null);
      const message = typeof body === 'object' && body !== null && typeof (body as { error?: { message?: unknown } }).error?.message === 'string'
        ? (body as { error: { message: string } }).error.message : null;
      if (message) throw new GameLinkError(message);
    }
    throw failure(response.status, site);
  }
  if (link.site === 'chess.com') {
    const body: unknown = await response.json().catch(() => null);
    const pgn = typeof body === 'object' && body !== null ? (body as { pgn?: unknown }).pgn : null;
    if (typeof pgn !== 'string' || !pgn.trim()) throw failure(502, site);
    return pgn;
  }
  const text = await response.text();
  if (!text.trim()) throw failure(404, site);
  return text;
}
