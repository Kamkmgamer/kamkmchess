import { useEffect, useRef, useState } from 'react';
import type { ProfileClient } from '../profile/client.js';
import type { PublicProfile } from '../profile/contracts.js';

/** What the seat-profile lookups of one workspace know. */
export interface SeatProfileState {
  /** The profiles whose lookups landed. */
  readonly profiles: ReadonlyMap<string, PublicProfile>;
  /** Labels whose lookup found no profile — guests, unnamed accounts. */
  readonly missed: ReadonlySet<string>;
  /** Labels with a lookup in flight, so a re-run never starts it twice. */
  readonly pending: ReadonlySet<string>;
}

export const EMPTY_SEAT_PROFILES: SeatProfileState = { profiles: new Map(), missed: new Set(), pending: new Set() };

/** Labels of a seat list that no cached state answers yet. */
export function missingLabels(labels: readonly string[], state: SeatProfileState): string[] {
  return labels.filter(label => !state.profiles.has(label) && !state.missed.has(label) && !state.pending.has(label));
}

/** The state with one profile recorded. */
export function markResolved(state: SeatProfileState, label: string, profile: PublicProfile): SeatProfileState {
  const pending = new Set(state.pending);
  pending.delete(label);
  return { profiles: new Map(state.profiles).set(label, profile), missed: state.missed, pending };
}

/** The state with one lookup recorded as finding nothing. */
export function markMissed(state: SeatProfileState, label: string): SeatProfileState {
  const pending = new Set(state.pending);
  pending.delete(label);
  return { profiles: state.profiles, missed: new Set(state.missed).add(label), pending };
}

/**
 * The labels the service gives a seat without a public name.
 *
 * A guest, an unnamed account and an anonymized participant all share one of
 * these, so none of them names a profile and none is looked up.
 */
const GENERIC_SEAT_LABELS = new Set(['guest', 'player', 'deleted player', 'white', 'black', 'opponent']);

/** One seat as the lookup reads it. */
export interface SeatProfileCandidate {
  readonly label: string;
  readonly control: { readonly kind: string } | null;
}

/**
 * The labels of a seat list that can name a public profile.
 *
 * Only a human seat carries the username its owner chose. An engine or an
 * agent seat is named after its model, and a generic label names nobody.
 */
export function profileLookupLabels(seats: readonly SeatProfileCandidate[]): string[] {
  const labels: string[] = [];
  for (const seat of seats) {
    if (seat.control !== null && seat.control.kind !== 'human') continue;
    const label = seat.label.trim();
    if (label.length === 0 || GENERIC_SEAT_LABELS.has(label.toLowerCase())) continue;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

/**
 * The public profiles behind a match's named seats.
 *
 * A signed-in seat's public label is the username that player chose in their
 * profile, so the label alone is enough to look their profile up — no
 * credential, no account id crosses anything. Every label is asked once for
 * the life of the screen: a live match view that updates every move never
 * refetches it, and a re-render never cancels an answer that is on its way.
 */
export function useSeatProfiles(labels: readonly string[], client: ProfileClient | null): ReadonlyMap<string, PublicProfile> {
  const [state, setState] = useState<SeatProfileState>(() => EMPTY_SEAT_PROFILES);
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const key = labels.join('\u0000');
  useEffect(() => {
    if (!client) return;
    for (const label of key.split('\u0000')) {
      if (label.length === 0 || asked.current.has(label)) continue;
      asked.current.add(label);
      client.readPublicProfileByUsername(label).then(
        profile => { if (mounted.current) setState(current => markResolved(current, label, profile)); },
        () => { if (mounted.current) setState(current => markMissed(current, label)); });
    }
  }, [key, client]);
  return state.profiles;
}
