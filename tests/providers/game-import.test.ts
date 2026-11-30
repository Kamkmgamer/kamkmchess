import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGameImport } from '../../server/game-import';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  })));
});

const LOOKUP = { game: { isFinished: true, endTime: Date.UTC(2024, 0, 31, 23, 59) / 1000,
  pgnHeaders: { White: 'Hikaru', Black: 'Gravity_Chess', Date: '2024.01.31' } } };
const ARCHIVE = { games: [
  { url: 'https://www.chess.com/game/live/111', pgn: '1. d4 *' },
  { url: 'https://www.chess.com/game/live/97872578329', pgn: '[White "Hikaru"]\n\n1. e4 c5 1-0' },
] };

async function fixture(routes: Record<string, () => Response>) {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('user-agent')).toBe('kamkm-chess-game-import/1.0');
    expect(init?.redirect).toBe('error');
    const route = routes[String(url)];
    return route ? route() : new Response('{}', { status: 404 });
  });
  const server = createServer(createGameImport({ fetch: fetcher as typeof fetch }));
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, fetcher };
}

describe('Chess.com game import', () => {
  it('finds the game in the archive of the month it ended', async () => {
    const f = await fixture({
      'https://www.chess.com/callback/live/game/97872578329': () => Response.json(LOOKUP),
      'https://api.chess.com/pub/player/hikaru/games/2024/01': () => Response.json(ARCHIVE),
    });
    const response = await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=97872578329`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pgn: '[White "Hikaru"]\n\n1. e4 c5 1-0' });
    expect(f.fetcher.mock.calls.map(call => String(call[0]))).toEqual([
      'https://www.chess.com/callback/live/game/97872578329',
      'https://api.chess.com/pub/player/hikaru/games/2024/01',
    ]);
  });

  it('only ever contacts chess.com, and refuses bad input before asking', async () => {
    const f = await fixture({});
    for (const query of ['site=evil.example&kind=live&id=1', 'site=chess.com&kind=live&id=..%2F..%2Fx', 'site=chess.com&kind=bullet&id=1']) {
      const response = await fetch(`${f.url}/api/game-import?${query}`);
      expect(response.status).toBe(400);
    }
    expect(f.fetcher).not.toHaveBeenCalled();
    const post = await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=1`, { method: 'POST' });
    expect(post.status).toBe(405);
  });

  it('refuses requests from other sites', async () => {
    const f = await fixture({});
    const response = await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=1`, { headers: { origin: 'https://elsewhere.example' } });
    expect(response.status).toBe(403);
    expect(f.fetcher).not.toHaveBeenCalled();
  });

  it('explains unfinished, missing and unarchived games', async () => {
    const f = await fixture({
      'https://www.chess.com/callback/live/game/1': () => Response.json({ game: { ...LOOKUP.game, isFinished: false } }),
      'https://www.chess.com/callback/live/game/3': () => Response.json(LOOKUP),
      'https://api.chess.com/pub/player/hikaru/games/2024/01': () => Response.json({ games: [] }),
    });
    const unfinished = await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=1`);
    expect(unfinished.status).toBe(409);
    expect((await unfinished.json() as { error: { message: string } }).error.message).toMatch(/once it ends/);
    expect((await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=2`)).status).toBe(404);
    const unarchived = await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=3`);
    expect(unarchived.status).toBe(404);
    expect((await unarchived.json() as { error: { message: string } }).error.message).toMatch(/not archived/);
  });

  it('does not follow a username Chess.com returns in an unexpected shape', async () => {
    const f = await fixture({
      'https://www.chess.com/callback/live/game/5': () => Response.json({ game: { ...LOOKUP.game, pgnHeaders: { White: '../../evil', Black: 'a b', Date: '2024.01.31' } } }),
    });
    expect((await fetch(`${f.url}/api/game-import?site=chess.com&kind=live&id=5`)).status).toBe(502);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
});
