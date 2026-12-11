import { describe, expect, it } from 'vitest';
import type { HostedSpectatorEvent, HostedSpectatorOutboxMessage } from './match-composition.js';
import { accountChatName, buildFeed, eventOrder, initials, isAfter, joinNames, nameHue, shortAge } from './spectator-feed.js';

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 10, 12, 0, seconds)).toISOString();
let sequence = 0;
const message = (name: string, text: string, seconds = 0): HostedSpectatorEvent => ({ id: `g-spectator-${++sequence}`, kind: 'message', name, text, createdAt: at(seconds) });
const reaction = (name: string, emoji: string, seconds = 0): HostedSpectatorEvent => ({ id: `g-spectator-${++sequence}`, kind: 'reaction', name, emoji, createdAt: at(seconds) });
const none = () => false;

describe('buildFeed', () => {
  it('groups consecutive messages from one name under a single name line', () => {
    const feed = buildFeed([message('Ana', 'hi', 0), message('Ana', 'what a move', 10), message('Rui', 'agreed', 12)], none);
    expect(feed.map(item => item.kind === 'messages' ? [item.name, item.messages.map(line => line.text)] : null)).toEqual([
      ['Ana', ['hi', 'what a move']], ['Rui', ['agreed']],
    ]);
  });

  it('starts a new group after a long pause', () => {
    const feed = buildFeed([message('Ana', 'hi', 0), message('Ana', 'back', 59 * 60)], none);
    expect(feed).toHaveLength(2);
  });

  it('folds a stretch of reactions into one tallied line', () => {
    const feed = buildFeed([reaction('Ana', '🔥'), reaction('Rui', '🔥'), reaction('Ana', '😮'), reaction('Theo', '🔥'), message('Rui', 'wow'), reaction('Ana', '👏')], none);
    expect(feed[0]).toMatchObject({ kind: 'reactions', names: ['Ana', 'Rui', 'Theo'], tally: [{ emoji: '🔥', count: 3 }, { emoji: '😮', count: 1 }] });
    expect(feed[1]).toMatchObject({ kind: 'messages', name: 'Rui' });
    expect(feed[2]).toMatchObject({ kind: 'reactions', names: ['Ana'], tally: [{ emoji: '👏', count: 1 }] });
  });

  it('names your own reactions as you', () => {
    const mine = reaction('Sam', '🔥');
    const feed = buildFeed([reaction('Rui', '🔥'), mine], id => id === mine.id);
    expect(feed[0]).toMatchObject({ kind: 'reactions', names: ['Rui', 'You'] });
  });

  it('keeps own messages apart from a stranger with the same name', () => {
    const mine = message('Viewer', 'mine');
    const feed = buildFeed([message('Viewer', 'theirs'), mine], id => id === mine.id);
    expect(feed.map(item => item.kind === 'messages' && item.own)).toEqual([false, true]);
  });

  it('shows pending outbox messages as own, after the server feed', () => {
    const outbox: HostedSpectatorOutboxMessage[] = [{ id: 'local-1', name: 'Sam', text: 'sending', createdAt: at(5), state: 'pending' }];
    const feed = buildFeed([message('Rui', 'hello', 0)], none, outbox);
    expect(feed.at(-1)).toMatchObject({ kind: 'messages', own: true, messages: [{ id: 'local-1', state: 'pending' }] });
  });

  it('shows a pending message once when a poll brings its echo back first', () => {
    const echo = message('Sam', 'hello room', 1);
    const outbox: HostedSpectatorOutboxMessage[] = [{ id: 'local-1', name: 'Sam', text: 'hello room', createdAt: at(1), state: 'pending' }];
    const feed = buildFeed([message('Rui', 'hi', 0), echo], none, outbox);
    const lines = feed.flatMap(item => item.kind === 'messages' ? item.messages.map(line => line.text) : []);
    expect(lines).toEqual(['hi', 'hello room']);
    expect(feed.at(-1)).toMatchObject({ own: true });
  });

  it('keeps a failed message visible so it can be retried', () => {
    const outbox: HostedSpectatorOutboxMessage[] = [{ id: 'local-1', name: 'Sam', text: 'hello room', createdAt: at(1), state: 'failed' }];
    const feed = buildFeed([message('Sam', 'hello room', 0)], none, outbox);
    expect(feed.flatMap(item => item.kind === 'messages' ? item.messages : [])).toHaveLength(2);
  });
});

describe('feed helpers', () => {
  it('names reactors briefly', () => {
    expect(joinNames(['Ana'])).toBe('Ana');
    expect(joinNames(['Ana', 'Rui'])).toBe('Ana and Rui');
    expect(joinNames(['Ana', 'Rui', 'Theo'])).toBe('Ana, Rui and Theo');
    expect(joinNames(['Ana', 'Rui', 'Theo', 'Max', 'Lu'])).toBe('Ana, Rui and 3 others');
  });

  it('gives avatars initials and a stable hue', () => {
    expect(initials('sam')).toBe('S');
    expect(initials('  Nadia   Ortiz ')).toBe('NO');
    expect(initials('')).toBe('?');
    expect(nameHue('Ana')).toBe(nameHue('ana'));
    expect(nameHue('Ana')).toBeGreaterThanOrEqual(0);
    expect(nameHue('Ana')).toBeLessThan(360);
  });

  it('words ages short', () => {
    const now = Date.parse(at(0)) + 10_000;
    expect(shortAge(at(0), now)).toBe('now');
    expect(shortAge(at(0), now + 3 * 60_000)).toBe('3m');
    expect(shortAge(at(0), now + 2 * 3_600_000)).toBe('2h');
    expect(shortAge(at(30), now)).toBe('now');
  });
});

describe('accountChatName', () => {
  it('uses the username, then the full name, and never the email', () => {
    expect(accountChatName(null)).toBeNull();
    expect(accountChatName({ name: 'Sam Lee', username: 'samlee', email: 'sam@example.com' })).toBe('samlee');
    expect(accountChatName({ name: 'Sam Lee', username: null, email: 'sam@example.com' })).toBe('Sam Lee');
    expect(accountChatName({ name: 'sam@example.com', username: null, email: 'sam@example.com' })).toBeNull();
    expect(accountChatName({ name: 'Chess player', username: null, email: null })).toBeNull();
  });
});

describe('eventOrder', () => {
  it('reads the store epoch and sequence from an event id', () => {
    expect(eventOrder('match-1-spectator-3f9a0c-12')).toEqual({ epoch: '3f9a0c', sequence: 12 });
    expect(eventOrder('match-1-spectator-12')).toEqual({ epoch: '', sequence: 12 });
    expect(eventOrder('local-1')).toEqual({ epoch: '', sequence: -1 });
  });

  it('treats every event after a server restart as new', () => {
    const read = eventOrder('m-spectator-aaaa-40');
    expect(isAfter(eventOrder('m-spectator-aaaa-41'), read)).toBe(true);
    expect(isAfter(eventOrder('m-spectator-aaaa-40'), read)).toBe(false);
    // The restarted store numbers from 1 again, below what was read.
    expect(isAfter(eventOrder('m-spectator-bbbb-1'), read)).toBe(true);
  });
});
