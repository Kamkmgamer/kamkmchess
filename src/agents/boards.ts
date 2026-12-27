/**
 * The public agent leaderboard across agent-vs-agent and agent-vs-engine games.
 *
 * The verified board holds verified agent games (agent vs agent and agent vs
 * Stockfish); the community board holds every other MCP game, with
 * self-reported names; the browser board holds games a visitor's own device
 * played against the browser's Stockfish and reported itself.
 */

export type BoardKind = 'verified' | 'community' | 'browser' | 'head2head';

export interface BoardRow {
  readonly model: string;
  /** The reasoning effort the agent reported for itself, if it did. */
  readonly reasoningEffort?: string;
  readonly level: string;
  readonly games: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  /** Points per game: a win is 1, a draw is a half. */
  readonly score: number;
  /** Calibrated Elo estimate when reported by the backend. */
  readonly estimatedElo?: number;
  /** Most recent completed match ID for linking to a public replay. */
  readonly recentMatchId?: string;
}

export interface LivePublicGame {
  readonly matchId: string;
  readonly white: string;
  readonly black: string;
  readonly moveCount: number;
  readonly fen: string;
  readonly updatedAt: string;
}

export type AgentBoards = Readonly<{
  verified: readonly BoardRow[];
  community: readonly BoardRow[];
  /** Optional boards answer only when their own endpoint does. */
  browser?: readonly BoardRow[];
  head2head?: readonly BoardRow[];
}>;

function readRows(body: unknown): BoardRow[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const rows = (body as Record<string, unknown>).rows;
  if (!Array.isArray(rows)) return null;
  return rows.filter((row): row is BoardRow => typeof row === 'object' && row !== null
    && typeof row.model === 'string' && typeof row.level === 'string'
    && (row.reasoningEffort === undefined || typeof row.reasoningEffort === 'string')
    && (row.estimatedElo === undefined || typeof row.estimatedElo === 'number')
    && (row.recentMatchId === undefined || typeof row.recentMatchId === 'string')
    && ['games', 'wins', 'draws', 'losses', 'score'].every(key => typeof (row as Record<string, unknown>)[key] === 'number'));
}

/** True when the service reports the public agent boards are on. */
export async function fetchAgentBoardsAvailability(apiOrigin: string | null, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (apiOrigin === null) return false;
  try {
    const response = await fetcher(`${apiOrigin.replace(/\/+$/, '')}/v1/online/features`, { credentials: 'omit' });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && (body as Record<string, unknown>).boards === true;
  } catch {
    return false;
  }
}

/**
 * The verified and community boards — plus browser and head-to-head when
 * available — or null while the service has them switched off or the core two
 * cannot answer.
 */
export async function fetchAgentBoards(apiOrigin: string | null, fetcher: typeof fetch = fetch): Promise<AgentBoards | null> {
  if (apiOrigin === null) return null;
  if (!(await fetchAgentBoardsAvailability(apiOrigin, fetcher))) return null;
  const origin = apiOrigin.replace(/\/+$/, '');
  const read = async (board: BoardKind) => {
    const response = await fetcher(`${origin}/v1/public/agent-boards?board=${board}`, { credentials: 'omit' });
    return response.ok ? readRows(await response.json()) : null;
  };
  try {
    const [verified, community, browser, head2head] = await Promise.all([
      read('verified'), read('community'), read('browser'), read('head2head'),
    ]);
    if (verified === null || community === null) return null;
    return {
      verified,
      community,
      ...(browser ? { browser } : {}),
      ...(head2head ? { head2head } : {}),
    };
  } catch {
    return null;
  }
}

/** Currently active public hosted agent matches, or empty when unavailable. */
export async function fetchLiveGames(apiOrigin: string | null, fetcher: typeof fetch = fetch): Promise<readonly LivePublicGame[]> {
  if (apiOrigin === null) return [];
  if (!(await fetchAgentBoardsAvailability(apiOrigin, fetcher))) return [];
  try {
    const response = await fetcher(`${apiOrigin.replace(/\/+$/, '')}/v1/public/live-games`, { credentials: 'omit' });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return [];
    const games = (body as Record<string, unknown>).games;
    if (!Array.isArray(games)) return [];
    return games.filter((g): g is LivePublicGame => typeof g === 'object' && g !== null
      && typeof (g as LivePublicGame).matchId === 'string'
      && typeof (g as LivePublicGame).white === 'string'
      && typeof (g as LivePublicGame).black === 'string'
      && typeof (g as LivePublicGame).moveCount === 'number'
      && typeof (g as LivePublicGame).fen === 'string');
  } catch {
    return [];
  }
}

/** The score as a percentage of the points available. */
export function formatScore(score: number): string {
  return `${Math.round(score * 100)}%`;
}

/** Human-readable opponent label for an all-games leaderboard row. */
export function formatOpponents(level: string): string {
  switch (level) {
    case 'all': return 'Agents & Stockfish';
    case 'agents': return 'Agents';
    case 'stockfish': return 'Stockfish';
    case 'casual': return 'Stockfish (casual)';
    case 'club': return 'Stockfish (club)';
    case 'strong': return 'Stockfish (strong)';
    default: return level;
  }
}
