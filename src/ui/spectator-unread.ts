import { useState } from 'react';
import type { HostedGameMeta } from './match-composition.js';
import { eventOrder, isAfter } from './spectator-feed.js';
import type { EventOrder } from './spectator-feed.js';

const NOTHING_READ: EventOrder = { epoch: '', sequence: -1 };

/**
 * Counts chat messages from others that arrived while the chat was out of
 * sight. Whatever was already said when the game opened counts as read, and
 * opening the chat reads everything up to the newest event. After a server
 * restart, every message in the new chat counts as new.
 */
export function useUnreadSpectatorMessages(hosted: HostedGameMeta | null, chatVisible: boolean): number {
  const events = hosted?.spectatorEvents() ?? [];
  const latest = events.length > 0 ? eventOrder(events.at(-1)!.id) : null;
  const [readUpTo, setReadUpTo] = useState<EventOrder>(latest ?? NOTHING_READ);
  if (chatVisible && latest && isAfter(latest, readUpTo)) setReadUpTo(latest);
  if (!hosted || chatVisible) return 0;
  return events.filter(event => event.kind === 'message' && isAfter(eventOrder(event.id), readUpTo) && !hosted.isOwnSpectatorEvent(event.id)).length;
}
