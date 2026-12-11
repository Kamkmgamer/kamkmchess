import { describe, expect, it } from 'vitest';
import {
  historyDateLabel,
  historyGameMeta,
  historyKindLabel,
  historyOutcomeLabel,
  historyScorePercent,
  historyScoredGames,
  profileJoinedLabel,
} from './profile-history';
import { profileInitial } from './profile-initial';
import type { OnlineHistoryEntry } from '../online/history';

const NOW = new Date(2026, 11, 10, 15, 0, 0).getTime();

function entry(overrides: Partial<OnlineHistoryEntry> = {}): OnlineHistoryEntry {
  return {
    matchId: 'match-1', replayPath: '/v1/public/matches/match-1/replay', gameKind: 'friend', outcome: 'win',
    scored: true, opponentLabel: 'Bob', completedAt: new Date(2026, 11, 10, 9, 0, 0).toISOString(), ...overrides,
  };
}

describe('the wording of a finished game', () => {
  it('names the outcome from the side of the profile and the kind in plain words', () => {
    expect(historyOutcomeLabel('win')).toBe('Won');
    expect(historyOutcomeLabel('loss')).toBe('Lost');
    expect(historyOutcomeLabel('draw')).toBe('Draw');
    expect(historyOutcomeLabel('abort')).toBe('Aborted');
    expect(historyKindLabel('queue')).toBe('Quick match');
    expect(historyKindLabel('friend')).toBe('Friend game');
    expect(historyKindLabel('fallback')).toBe('Engine game');
  });

  it('dates recent games as today and yesterday and older ones by day', () => {
    expect(historyDateLabel(new Date(2026, 11, 10, 1, 0).toISOString(), NOW, 'en-GB')).toBe('Today');
    expect(historyDateLabel(new Date(2026, 11, 9, 23, 0).toISOString(), NOW, 'en-GB')).toBe('Yesterday');
    expect(historyDateLabel(new Date(2026, 10, 2, 12, 0).toISOString(), NOW, 'en-GB')).toBe('2 Nov');
    expect(historyDateLabel(new Date(2025, 10, 2, 12, 0).toISOString(), NOW, 'en-GB')).toBe('2 Nov 2025');
    expect(historyDateLabel('not a date', NOW)).toBe('');
  });

  it('says when a finished game did not count', () => {
    expect(historyGameMeta(entry(), NOW, 'en-GB')).toBe('Friend game · Today');
    expect(historyGameMeta(entry({ scored: false }), NOW, 'en-GB')).toBe('Friend game · Today · Not scored');
    // An abort is named as an abort already.
    expect(historyGameMeta(entry({ outcome: 'abort', scored: false }), NOW, 'en-GB')).toBe('Friend game · Today');
  });
});

describe('the record of a profile', () => {
  it('counts the scored games and the chess score', () => {
    const totals = { wins: 3, draws: 2, losses: 1, aborts: 4, scored: 6 };
    expect(historyScoredGames(totals)).toBe(6);
    // Three wins and two draws are four of six points.
    expect(historyScorePercent(totals)).toBe(67);
    expect(historyScorePercent({ wins: 0, draws: 0, losses: 0, aborts: 2, scored: 0 })).toBeNull();
  });

  it('names the month a profile joined', () => {
    expect(profileJoinedLabel('2026-03-14T10:00:00Z', 'en-GB')).toBe('Joined March 2026');
    expect(profileJoinedLabel('soon')).toBe('');
  });
});

describe('the initial of an avatar', () => {
  it('shows the first letter or digit of a public name', () => {
    expect(profileInitial('alice')).toBe('A');
    expect(profileInitial('  émile')).toBe('É');
    expect(profileInitial('7seas')).toBe('7');
    expect(profileInitial('-dash')).toBe('');
    expect(profileInitial(null)).toBe('');
  });
});
