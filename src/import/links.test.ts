import { describe, expect, it, vi } from 'vitest';
import { fetchLinkedPgn, GameLinkError, parseGameLink } from './links.js';

describe('game links', () => {
  it('recognizes Lichess games, player links, embeds and studies', () => {
    expect(parseGameLink('https://lichess.org/abcdEFGH')).toEqual({ site: 'lichess', kind: 'game', id: 'abcdEFGH' });
    expect(parseGameLink('lichess.org/abcdEFGH1234#32')).toEqual({ site: 'lichess', kind: 'game', id: 'abcdEFGH' });
    expect(parseGameLink('https://lichess.org/abcdEFGH/black')).toEqual({ site: 'lichess', kind: 'game', id: 'abcdEFGH' });
    expect(parseGameLink('https://lichess.org/embed/game/abcdEFGH?theme=auto')).toEqual({ site: 'lichess', kind: 'game', id: 'abcdEFGH' });
    expect(parseGameLink('https://lichess.org/study/AbCdEfGh/IjKlMnOp')).toEqual({ site: 'lichess', kind: 'study', study: 'AbCdEfGh', chapter: 'IjKlMnOp' });
  });

  it('recognizes Chess.com live and daily links', () => {
    expect(parseGameLink('https://www.chess.com/game/live/97872578329')).toEqual({ site: 'chess.com', kind: 'live', id: '97872578329' });
    expect(parseGameLink('chess.com/game/daily/123456?move=4')).toEqual({ site: 'chess.com', kind: 'daily', id: '123456' });
    expect(parseGameLink('https://www.chess.com/live/game/42')).toEqual({ site: 'chess.com', kind: 'live', id: '42' });
    expect(parseGameLink('https://www.chess.com/analysis/game/live/42')).toEqual({ site: 'chess.com', kind: 'live', id: '42' });
  });

  it('leaves PGN text, other pages and other sites alone', () => {
    expect(parseGameLink('1. e4 e5')).toBeNull();
    expect(parseGameLink('https://lichess.org/analysis')).toBeNull();
    expect(parseGameLink('https://lichess.org/@/alice')).toBeNull();
    expect(parseGameLink('https://www.chess.com/member/someone')).toBeNull();
    expect(parseGameLink('https://example.com/abcdEFGH')).toBeNull();
    expect(parseGameLink('https://lichess.org.evil.example/abcdEFGH')).toBeNull();
  });

  it('asks Lichess directly and Chess.com through this site', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => String(url).includes('lichess')
      ? new Response('1. e4 *', { status: 200 })
      : Response.json({ pgn: '1. d4 *' }));
    await expect(fetchLinkedPgn({ site: 'lichess', kind: 'game', id: 'abcdEFGH' }, { fetch: fetcher as typeof fetch })).resolves.toBe('1. e4 *');
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://lichess.org/game/export/abcdEFGH?clocks=false&evals=false&literate=false');
    await expect(fetchLinkedPgn({ site: 'chess.com', kind: 'live', id: '42' }, { fetch: fetcher as typeof fetch, origin: 'https://chess.example' })).resolves.toBe('1. d4 *');
    expect(String(fetcher.mock.calls[1]![0])).toBe('https://chess.example/api/game-import?site=chess.com&kind=live&id=42');
    for (const [, init] of fetcher.mock.calls as unknown as [string, RequestInit][]) expect(init.credentials).toBe('omit');
  });

  it('turns failures into plain messages', async () => {
    const missing = vi.fn(async () => new Response('', { status: 404 }));
    await expect(fetchLinkedPgn({ site: 'lichess', kind: 'game', id: 'abcdEFGH' }, { fetch: missing as typeof fetch })).rejects.toThrow('could not find that game');
    const explained = vi.fn(async () => Response.json({ error: { message: 'Chess.com shares a game once it ends.' } }, { status: 409 }));
    await expect(fetchLinkedPgn({ site: 'chess.com', kind: 'live', id: '1' }, { fetch: explained as typeof fetch, origin: 'https://x.example' })).rejects.toThrow('once it ends');
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(fetchLinkedPgn({ site: 'lichess', kind: 'game', id: 'abcdEFGH' }, { fetch: offline as typeof fetch })).rejects.toBeInstanceOf(GameLinkError);
  });
});
