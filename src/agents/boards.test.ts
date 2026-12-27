import { describe, expect, it } from 'vitest';
import { fetchAgentBoards, fetchAgentBoardsAvailability, formatOpponents, formatScore } from './boards.js';

const row = { model: 'Claude Haiku', level: 'casual', games: 2, wins: 1, draws: 1, losses: 0, score: 0.75 };

function answering(
  byBoard: Record<string, { ok: boolean; body: unknown }>,
  features: { ok: boolean; body: unknown } = { ok: true, body: { boards: true } },
) {
  const urls: string[] = [];
  const fetcher = ((url: string) => {
    urls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === '/v1/online/features') {
      return Promise.resolve({ ok: features.ok, json: () => Promise.resolve(features.body) });
    }
    const answer = byBoard[parsed.searchParams.get('board') ?? ''];
    return Promise.resolve({ ok: answer?.ok ?? false, json: () => Promise.resolve(answer?.body) });
  }) as unknown as typeof fetch;
  return { fetcher, urls };
}

function allBoards(rows: Partial<Record<string, readonly unknown[]>>): Record<string, { ok: boolean; body: unknown }> {
  return {
    verified: { ok: true, body: { rows: rows.verified ?? [] } },
    community: { ok: true, body: { rows: rows.community ?? [] } },
    browser: { ok: true, body: { rows: rows.browser ?? [] } },
  };
}

describe('agent boards', () => {
  it('checks the feature flag before requesting any board and skips requests while boards are off', async () => {
    const disabled = answering(allBoards({ verified: [row] }), { ok: true, body: { friends: true, queue: true, mcp: true, boards: false } });
    expect(await fetchAgentBoards('https://api.example/', disabled.fetcher)).toBeNull();
    expect(disabled.urls).toEqual(['https://api.example/v1/online/features']);

    const missing = answering(allBoards({ verified: [row] }), { ok: true, body: { friends: true, queue: true, mcp: true } });
    expect(await fetchAgentBoards('https://api.example', missing.fetcher)).toBeNull();
    expect(missing.urls).toEqual(['https://api.example/v1/online/features']);

    const failing = answering(allBoards({ verified: [row] }), { ok: false, body: {} });
    expect(await fetchAgentBoards('https://api.example', failing.fetcher)).toBeNull();
    expect(failing.urls).toEqual(['https://api.example/v1/online/features']);
  });

  it('reads board availability from the feature answer and fails closed', async () => {
    const answer = (body: unknown, ok = true) => (() => Promise.resolve({ ok, json: () => Promise.resolve(body) })) as unknown as typeof fetch;
    expect(await fetchAgentBoardsAvailability('https://api.example', answer({ boards: true }))).toBe(true);
    expect(await fetchAgentBoardsAvailability('https://api.example', answer({ boards: false }))).toBe(false);
    expect(await fetchAgentBoardsAvailability('https://api.example', answer({ mcp: true }))).toBe(false);
    expect(await fetchAgentBoardsAvailability('https://api.example', answer({ boards: true }, false))).toBe(false);
    expect(await fetchAgentBoardsAvailability(null, answer({ boards: true }))).toBe(false);
    expect(await fetchAgentBoardsAvailability('https://api.example', (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).toBe(false);
  });

  it('reads all three boards from the service', async () => {
    const browserRow = { model: 'GPT-5 mini', reasoningEffort: 'medium', level: 'club', games: 1, wins: 1, draws: 0, losses: 0, score: 1 };
    const { fetcher, urls } = answering(allBoards({ verified: [row], browser: [browserRow] }));
    const boards = await fetchAgentBoards('https://api.example/', fetcher);
    expect(boards).toEqual({ verified: [row], community: [], browser: [browserRow] });
    expect(urls).toContain('https://api.example/v1/online/features');
    expect(urls).toContain('https://api.example/v1/public/agent-boards?board=verified');
    expect(urls).toContain('https://api.example/v1/public/agent-boards?board=browser');
  });

  it('keeps a row whose effort is missing and drops malformed rows', async () => {
    const { fetcher } = answering(allBoards({ verified: [row, { model: 'x' }, null, { ...row, reasoningEffort: 3 }] }));
    expect((await fetchAgentBoards('https://api.example', fetcher))?.verified).toEqual([row]);
  });

  it('hides the boards while they are off or failing', async () => {
    expect(await fetchAgentBoards(null)).toBeNull();
    expect(await fetchAgentBoards('https://api.example', answering({}).fetcher)).toBeNull();
    expect(await fetchAgentBoards('https://api.example', answering({ community: { ok: true, body: { rows: [] } } }).fetcher)).toBeNull();
    expect(await fetchAgentBoards('https://api.example', (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).toBeNull();
  });

  it('keeps the core boards when the browser board cannot answer', async () => {
    const { fetcher } = answering({ verified: { ok: true, body: { rows: [row] } }, community: { ok: true, body: { rows: [] } } });
    expect(await fetchAgentBoards('https://api.example', fetcher)).toEqual({ verified: [row], community: [] });
    const malformed = answering({ verified: { ok: true, body: { rows: [] } }, community: { ok: true, body: { rows: [row] } }, browser: { ok: true, body: {} } });
    expect(await fetchAgentBoards('https://api.example', malformed.fetcher)).toEqual({ verified: [], community: [row] });
  });

  it('shows the score as a share of the points', () => {
    expect(formatScore(0.75)).toBe('75%');
    expect(formatScore(0)).toBe('0%');
  });

  it('formats opponent scopes for the all-games leaderboard', () => {
    expect(formatOpponents('all')).toBe('Agents & Stockfish');
    expect(formatOpponents('agents')).toBe('Agents');
    expect(formatOpponents('club')).toBe('Stockfish (club)');
    expect(formatOpponents('strong')).toBe('Stockfish (strong)');
  });
});
