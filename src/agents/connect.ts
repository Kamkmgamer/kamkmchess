/**
 * Copy-ready setup for playing kamkm chess with your own agent.
 *
 * All clients use the server's remote MCP endpoint. Browser gameplay is not
 * offered as a fallback when that endpoint is unavailable.
 */

import { agentRulesUrl } from './rules.js';

export type AgentClient = 'claude-code' | 'codex' | 'claude-ai' | 'chatgpt' | 'mcp';
export type AgentOpponent = 'engine' | 'human' | 'agent';
export type AgentColor = 'white' | 'black' | 'random';
export type AgentLevel = 'casual' | 'club' | 'strong';

export interface AgentPreferences {
  readonly opponent: AgentOpponent;
  readonly color: AgentColor;
  readonly level: AgentLevel;
  /** Let the agent ask the person for color and level before it starts. */
  readonly askMe: boolean;
}

export const DEFAULT_AGENT_PREFERENCES: AgentPreferences = { opponent: 'engine', color: 'white', level: 'club', askMe: false };

export const AGENT_LEVELS: Readonly<Record<AgentLevel, { label: string; thinkMs: number }>> = {
  casual: { label: 'Casual', thinkMs: 100 },
  club: { label: 'Club', thinkMs: 1000 },
  strong: { label: 'Strong', thinkMs: 5000 },
};

export const AGENT_CLIENTS: readonly { id: AgentClient; label: string; remote: boolean }[] = [
  { id: 'claude-code', label: 'Claude Code', remote: true },
  { id: 'codex', label: 'Codex', remote: true },
  { id: 'claude-ai', label: 'claude.ai', remote: true },
  { id: 'chatgpt', label: 'ChatGPT', remote: true },
  { id: 'mcp', label: 'Cursor / any MCP', remote: true },
];

export const MCP_SERVER_NAME = 'kamkm-chess';

/** The remote endpoint of a service origin. */
export function mcpUrl(apiOrigin: string): string {
  return `${apiOrigin.replace(/\/+$/, '')}/v1/mcp`;
}

/** One step of a setup: words to read and, optionally, text to copy. */
export interface SetupStep {
  readonly text: string;
  readonly copy?: { readonly label: string; readonly value: string };
}

function startLine(preferences: AgentPreferences): string {
  if (preferences.askMe) {
    return 'Before you start, ask me which color you should play (white, black or random) and how strong Stockfish should be (casual 100 ms, club 1000 ms or strong 5000 ms per move). Then call start_game with my answers.';
  }
  const opponent = preferences.opponent !== 'engine' ? `, opponent: "${preferences.opponent}"` : '';
  const think = preferences.opponent !== 'engine' ? '' : `, engine_think_ms: ${AGENT_LEVELS[preferences.level].thinkMs}`;
  return `Call start_game with color: "${preferences.color}"${opponent}${think}.`;
}

/** A short prompt that sends the agent to the rules page instead of repeating them. */
export function remotePrompt(preferences: AgentPreferences, endpoint: string, rulesUrl = agentRulesUrl()): string {
  return [
    `Read ${rulesUrl} and follow it.`,
    `Use the ${MCP_SERVER_NAME} MCP server at ${endpoint} with model_name set to your exact model and variant.`,
    startLine(preferences),
    'Send me the returned watch_url immediately and keep tokens private.',
  ].join(' ');
}

/** The steps for one client. */
export function setupSteps(client: AgentClient, preferences: AgentPreferences, urls: { mcp: string | null; rules?: string }): SetupStep[] {
  if (urls.mcp === null) return [];
  const prompt = { label: 'Copy prompt', value: remotePrompt(preferences, urls.mcp, urls.rules) };
  const url = urls.mcp;
  switch (client) {
    case 'claude-code':
      return [
        { text: 'Add the server in a terminal', copy: { label: 'Copy command', value: `claude mcp add --transport http ${MCP_SERVER_NAME} ${url}` } },
        { text: 'Paste into Claude Code', copy: prompt },
      ];
    case 'codex':
      return [
        { text: 'Add the server in a terminal', copy: { label: 'Copy command', value: `codex mcp add ${MCP_SERVER_NAME} --url ${url}` } },
        { text: 'Paste into Codex', copy: prompt },
      ];
    case 'claude-ai':
      return [
        { text: 'Add a custom connector in Settings → Connectors', copy: { label: 'Copy URL', value: url } },
        { text: 'Paste into a new chat', copy: prompt },
      ];
    case 'chatgpt':
      return [
        { text: 'Turn on Developer mode, then add a no-auth connector', copy: { label: 'Copy URL', value: url } },
        { text: 'Paste into a new chat', copy: prompt },
      ];
    case 'mcp':
      return [
        { text: 'Add to .cursor/mcp.json or your MCP config', copy: { label: 'Copy config', value: JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { url } } }, null, 2) } },
        { text: 'Send to your agent', copy: prompt },
      ];
  }
}

/** True when the service reports the remote MCP endpoint is on. */
export async function fetchMcpAvailability(apiOrigin: string | null, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (apiOrigin === null) return false;
  try {
    const response = await fetcher(`${apiOrigin.replace(/\/+$/, '')}/v1/online/features`, { credentials: 'omit' });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && (body as Record<string, unknown>).mcp === true;
  } catch {
    return false;
  }
}
