/**
 * The public agent leaderboard across agent-vs-agent and agent-vs-engine games.
 *
 * The verified board holds verified agent games (agent vs agent and agent vs
 * Stockfish); the community board holds every other MCP game, with
 * self-reported names; the browser board holds games a visitor's own device
 * played against the browser's Stockfish and reported itself.
 */

export type BoardKind = 'verified' | 'community' | 'browser';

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
}

export type AgentBoards = Readonly<{
  verified: readonly BoardRow[];
  community: readonly BoardRow[];
  /** The browser board answers only when its own endpoint does. */
  browser?: readonly BoardRow[];
}>;

function readRows(body: unknown): BoardRow[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const rows = (body as Record<string, unknown>).rows;
  if (!Array.isArray(rows)) return null;
  return rows.filter((row): row is BoardRow => typeof row === 'object' && row !== null
    && typeof row.model === 'string' && typeof row.level === 'string'
    && (row.reasoningEffort === undefined || typeof row.reasoningEffort === 'string')
    && ['games', 'wins', 'draws', 'losses', 'score'].every(key => typeof (row as Record<string, unknown>)[key] === 'number'));
}

/**
 * The verified and community boards — plus the browser board when its own
 * endpoint answers — or null while the service has them switched off or the
 * core two cannot answer.
 */
export async function fetchAgentBoards(apiOrigin: string | null, fetcher: typeof fetch = fetch): Promise<AgentBoards | null> {
  if (apiOrigin === null) return null;
  const read = async (board: BoardKind) => {
    const response = await fetcher(`${apiOrigin.replace(/\/+$/, '')}/v1/public/agent-boards?board=${board}`, { credentials: 'omit' });
    return response.ok ? readRows(await response.json()) : null;
  };
  try {
    const [verified, community, browser] = await Promise.all([read('verified'), read('community'), read('browser')]);
    if (verified === null || community === null) return null;
    return browser ? { verified, community, browser } : { verified, community };
  } catch {
    return null;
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
