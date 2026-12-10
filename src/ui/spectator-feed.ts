import type { HostedSpectatorEvent, HostedSpectatorOutboxMessage } from './match-composition.js';

/** Messages from one name this close together read as one turn of the conversation. */
const GROUP_GAP_MS = 2 * 60_000;

export interface FeedMessage {
  readonly id: string;
  /** Stays the same from pending to sent, so the row is not rebuilt. */
  readonly key: string;
  readonly text: string;
  readonly createdAt: string;
  /** Shown faded until the server accepts it; failed ones offer a retry. */
  readonly state?: 'pending' | 'failed';
}

export interface MessageGroup {
  readonly kind: 'messages';
  readonly key: string;
  readonly name: string;
  readonly own: boolean;
  readonly messages: readonly FeedMessage[];
}

export interface ReactionRun {
  readonly kind: 'reactions';
  readonly key: string;
  /** Distinct names in order of first reaction. */
  readonly names: readonly string[];
  /** Emoji with how often each was sent in this run, in order of first use. */
  readonly tally: readonly { emoji: string; count: number }[];
  readonly createdAt: string;
}

export type FeedItem = MessageGroup | ReactionRun;

/** How far back a pending message looks for its own echo from an early poll. */
const ECHO_WINDOW = 6;

/**
 * Folds the flat spectator event list into what the chat shows: consecutive
 * messages from one name become one group under a single name line, and a
 * stretch of reactions between messages becomes one tallied line instead of
 * a wall of single emoji.
 */
export function buildFeed(events: readonly HostedSpectatorEvent[], isOwn: (id: string) => boolean, outbox: readonly HostedSpectatorOutboxMessage[] = [],
  keyOf: (id: string) => string = id => id): FeedItem[] {
  // A poll can bring a pending message's echo back before its own post
  // answers. That echo stands in for the pending copy, so it shows once.
  const echoes = new Map<string, string>();
  const local = outbox.filter(message => {
    if (message.state !== 'pending') return true;
    const echo = events.slice(-ECHO_WINDOW).find(event => event.kind === 'message' && !isOwn(event.id) && !echoes.has(event.id)
      && event.name === message.name && event.text === message.text);
    if (!echo) return true;
    echoes.set(echo.id, message.id);
    return false;
  });
  const own = (id: string) => echoes.has(id) || isOwn(id);
  const items: FeedItem[] = [];
  const push = (name: string, own: boolean, message: FeedMessage) => {
    const last = items.at(-1);
    if (last?.kind === 'messages' && last.name === name && last.own === own) {
      const previous = last.messages.at(-1)!;
      if (Date.parse(message.createdAt) - Date.parse(previous.createdAt) < GROUP_GAP_MS) {
        items[items.length - 1] = { ...last, messages: [...last.messages, message] };
        return;
      }
    }
    items.push({ kind: 'messages', key: `m-${message.key}`, name, own, messages: [message] });
  };
  for (const event of events) {
    if (event.kind === 'message') {
      push(event.name, own(event.id), { id: event.id, key: echoes.get(event.id) ?? keyOf(event.id), text: event.text ?? '', createdAt: event.createdAt });
      continue;
    }
    const emoji = event.emoji ?? '';
    const reactor = own(event.id) ? 'You' : event.name;
    const last = items.at(-1);
    if (last?.kind === 'reactions') {
      const tally = last.tally.some(entry => entry.emoji === emoji)
        ? last.tally.map(entry => entry.emoji === emoji ? { emoji, count: entry.count + 1 } : entry)
        : [...last.tally, { emoji, count: 1 }];
      const names = last.names.includes(reactor) ? last.names : [...last.names, reactor];
      items[items.length - 1] = { ...last, names, tally, createdAt: event.createdAt };
      continue;
    }
    items.push({ kind: 'reactions', key: `r-${event.id}`, names: [reactor], tally: [{ emoji, count: 1 }], createdAt: event.createdAt });
  }
  for (const message of local) push(message.name, true, { id: message.id, key: message.id, text: message.text, createdAt: message.createdAt, state: message.state });
  return items;
}

/** "Sam", "Sam and Rui", "Sam, Rui and 3 others". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** A stable hue for a name, so one person keeps one color across the feed. */
export function nameHue(name: string): number {
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % 360;
}

/** One or two letters for the avatar of a name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = [...words[0]!][0] ?? '?';
  const second = words.length > 1 ? [...words.at(-1)!][0] ?? '' : '';
  return (first + second).toUpperCase();
}

/** "now", "3m", "2h": short enough to sit beside a name. */
export function shortAge(createdAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(createdAt)) / 1000));
  if (!Number.isFinite(seconds) || seconds < 45) return 'now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

/** Where an event sits in the server's chat: the store epoch and the per-game sequence number. */
export interface EventOrder {
  readonly epoch: string;
  readonly sequence: number;
}

/**
 * Reads `<game>-spectator-<epoch>-<n>` from an event id. Ids without an epoch
 * read as epoch '', and an id that names neither reads as sequence -1.
 */
export function eventOrder(id: string): EventOrder {
  const match = /-spectator-(?:([A-Za-z0-9]+)-)?(\d+)$/.exec(id);
  return match ? { epoch: match[1] ?? '', sequence: Number(match[2]) } : { epoch: '', sequence: -1 };
}

/** Whether `order` came after `mark`. A different epoch means the server restarted, so everything in it is new. */
export function isAfter(order: EventOrder, mark: EventOrder): boolean {
  return order.epoch !== mark.epoch || order.sequence > mark.sequence;
}

/** The events in `events` whose ids were not in `seen`, in feed order. */
export function unseen(events: readonly HostedSpectatorEvent[], seen: ReadonlySet<string>): HostedSpectatorEvent[] {
  return events.filter(event => !seen.has(event.id));
}

/**
 * The chat name of a signed-in account: its username, else its full name. Never the email, which
 * the account falls back to for its own label but which would be public in the chat.
 */
export function accountChatName(user: { readonly name: string; readonly username: string | null; readonly email: string | null } | null): string | null {
  if (!user) return null;
  if (user.username) return user.username.slice(0, 40);
  const name = user.name.trim();
  if (!name || name === user.email || name === 'Chess player' || name.includes('@')) return null;
  return name.slice(0, 40);
}
