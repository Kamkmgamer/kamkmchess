/**
 * The reads behind a profile's game history.
 *
 * The history and the replays are public reads, so they need no credential:
 * the profile page and the history section of online play read them the same
 * way. Each hook keys its answer by the request it made, so a late answer for
 * another profile is never shown.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchOnlineProfileHistory, fetchOnlinePublicReplay } from '../online/history.js';
import type { OnlineProfileHistory } from '../online/history.js';
import type { OwnProfile } from '../profile/contracts.js';
import type { ProfileClient } from '../profile/client.js';
import { capturePublicOnlineReplay } from '../review/online-replay.js';
import { getBoardStyle } from './board-style.js';
import { getPieceStyle } from './piece-style.js';
import type { RecapInput } from './RecapPage.js';

export type ProfileReadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ProfileHistoryRead {
  readonly status: ProfileReadStatus;
  readonly history: OnlineProfileHistory | null;
  readonly error: string;
  readonly retry: () => void;
}

/** How often, and how many times, a game that just ended is looked for. */
export const PROFILE_HISTORY_FOLLOW_UP_MS = 2_000;
export const PROFILE_HISTORY_FOLLOW_UPS = 6;

export interface ProfileHistoryOptions {
  /** A new revision reads the history again, for example on each visit. */
  readonly revision?: number;
  /**
   * Games that ended in this browser and belong in the history. The service
   * publishes a finished game a moment after it ends, so while one of them
   * is missing the history is read again a few times.
   */
  readonly expected?: readonly string[];
}

/**
 * Reads the published game history of one profile.
 *
 * A read again keeps the previous answer of the same profile on screen until
 * the new one arrives, so a refresh never flashes a loading state.
 */
export function useProfileHistory(profileId: string | null, baseUrl: string | null, options: ProfileHistoryOptions = {}): ProfileHistoryRead {
  const revision = options.revision ?? 0;
  const expected = options.expected ?? [];
  const expectedKey = expected.join(',');
  const [attempt, setAttempt] = useState(0);
  const source = profileId && baseUrl ? JSON.stringify([profileId, baseUrl]) : null;
  // The follow-ups of one visit and one set of expected games.
  const followScope = JSON.stringify([source, revision, expectedKey]);
  const [follow, setFollow] = useState({ scope: '', count: 0 });
  const followUps = follow.scope === followScope ? follow.count : 0;
  const key = source === null ? null : JSON.stringify([source, attempt, revision, followUps]);
  const [answer, setAnswer] = useState<{ readonly source: string; readonly key: string; readonly history: OnlineProfileHistory | null; readonly error: string } | null>(null);
  useEffect(() => {
    if (key === null || source === null || !profileId || !baseUrl) return;
    let current = true;
    fetchOnlineProfileHistory(profileId, { baseUrl }).then(
      history => { if (current) setAnswer({ source, key, history, error: '' }); },
      () => { if (current) setAnswer({ source, key, history: null, error: 'Your games could not be loaded.' }); },
    );
    return () => { current = false; };
  }, [key, source, profileId, baseUrl]);
  const retry = (): void => setAttempt(value => value + 1);
  const settled = answer !== null && answer.key === key ? answer : null;
  const shown = answer !== null && answer.source === source ? answer : null;
  const published = settled?.history?.games ?? null;
  const missing = published !== null && expected.some(matchId => !published.some(game => game.matchId === matchId));
  useEffect(() => {
    if (!missing || followUps >= PROFILE_HISTORY_FOLLOW_UPS) return;
    const timer = window.setTimeout(() => setFollow(current => ({
      scope: followScope, count: (current.scope === followScope ? current.count : 0) + 1,
    })), PROFILE_HISTORY_FOLLOW_UP_MS);
    return () => window.clearTimeout(timer);
  }, [missing, followUps, followScope]);
  return {
    // A failed read that is being tried again reads as loading, not as an
    // empty history.
    status: source === null ? 'idle' : shown === null || (shown.error && !settled) ? 'loading' : shown.error ? 'error' : 'ready',
    history: shown?.history ?? null,
    error: settled?.error ?? '',
    retry,
  };
}

export interface OwnProfileRead {
  readonly status: ProfileReadStatus;
  readonly profile: OwnProfile | null;
  readonly retry: () => void;
}

/** Reads the signed-in account's own public profile. */
export function useOwnProfile(client: ProfileClient | null): OwnProfileRead {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ readonly client: ProfileClient; readonly attempt: number; readonly profile: OwnProfile | null } | null>(null);
  useEffect(() => {
    if (!client) return;
    let current = true;
    client.readOwnProfile().then(
      profile => { if (current) setAnswer({ client, attempt, profile }); },
      () => { if (current) setAnswer({ client, attempt, profile: null }); },
    );
    return () => { current = false; };
  }, [client, attempt]);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const settled = answer !== null && answer.client === client && answer.attempt === attempt ? answer : null;
  return {
    status: client === null ? 'idle' : settled === null ? 'loading' : settled.profile ? 'ready' : 'error',
    profile: settled?.profile ?? null,
    retry,
  };
}

export interface PublicGameReview {
  /** The review to show, once a game was opened. */
  readonly input: RecapInput | null;
  /** The game that is being opened. */
  readonly opening: string | null;
  readonly error: string;
  readonly open: (matchId: string) => void;
  readonly close: () => void;
}

/**
 * Opens a published game in the review.
 *
 * The board faces the side the viewer played when their public name is one
 * of the players, and White otherwise.
 */
export function usePublicGameReview(baseUrl: string | null, viewerName: string | null): PublicGameReview {
  const [input, setInput] = useState<RecapInput | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => {
    const counter = request;
    return () => { counter.current += 1; };
  }, []);
  const open = useCallback((matchId: string) => {
    if (!baseUrl) return;
    const ticket = ++request.current;
    setOpening(matchId);
    setError('');
    fetchOnlinePublicReplay(matchId, { baseUrl }).then(published => {
      if (request.current !== ticket) return;
      const replay = capturePublicOnlineReplay(published);
      const seat = published.participants.find(participant => viewerName !== null && participant.publicLabel === viewerName)?.seat;
      setInput({ replay, boardStyle: getBoardStyle(), pieceStyle: getPieceStyle(), orientation: seat === 'black' ? 'black' : 'white', initialView: 'review' });
    }).catch(() => {
      if (request.current !== ticket) return;
      setError('This game could not be opened. Try again in a moment.');
    }).finally(() => {
      if (request.current === ticket) setOpening(null);
    });
  }, [baseUrl, viewerName]);
  const close = useCallback(() => { request.current += 1; setInput(null); setOpening(null); }, []);
  return { input, opening, error, open, close };
}
