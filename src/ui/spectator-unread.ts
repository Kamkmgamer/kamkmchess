import { useState } from 'react';
import type { HostedGameMeta } from './match-composition.js';
import { eventSequence } from './spectator-feed.js';

/**
 * Counts chat messages from others that arrived while the chat was out of
 * sight. Whatever was already said when the game opened counts as read, and
 * opening the chat reads everything up to the newest event.
 */
export function useUnreadSpectatorMessages(hosted: HostedGameMeta | null, chatVisible: boolean): number {
  const events = hosted?.spectatorEvents() ?? [];
  const latest = events.length > 0 ? eventSequence(events.at(-1)!.id) : -1;
  const [readUpTo, setReadUpTo] = useState(latest);
  if (chatVisible && readUpTo < latest) setReadUpTo(latest);
  if (!hosted || chatVisible) return 0;
  return events.filter(event => event.kind === 'message' && eventSequence(event.id) > readUpTo && !hosted.isOwnSpectatorEvent(event.id)).length;
}
