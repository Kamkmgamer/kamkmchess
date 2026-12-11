/**
 * The wording of a published game history.
 *
 * The profile page and the history section of online play show the same
 * games, so they share one wording: the outcome from the side of the profile,
 * the kind of game in plain words, and a short date.
 */
import type { OnlineGameKind, OnlineHistoryEntry, OnlineHistoryTotals, OnlineOutcome } from '../online/history.js';

/** The outcome of a published game, from the side of the profile. */
export function historyOutcomeLabel(outcome: OnlineOutcome): string {
  switch (outcome) {
    case 'win': return 'Won';
    case 'draw': return 'Draw';
    case 'loss': return 'Lost';
    case 'abort': return 'Aborted';
  }
}

/** The kind of a published game, in plain words. */
export function historyKindLabel(kind: OnlineGameKind): string {
  switch (kind) {
    case 'friend': return 'Friend game';
    case 'queue': return 'Quick match';
    case 'fallback': return 'Engine game';
  }
}

function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * The short date of a finished game.
 *
 * Recent games read as "Today" and "Yesterday"; older ones carry the day and
 * the month, and the year once it is not the current one.
 */
export function historyDateLabel(iso: string, now: number = Date.now(), locale?: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(time);
}

/** The meta line of one finished game: its kind, its date, and whether it counted. */
export function historyGameMeta(game: OnlineHistoryEntry, now: number = Date.now(), locale?: string): string {
  const parts = [historyKindLabel(game.gameKind), historyDateLabel(game.completedAt, now, locale)];
  if (!game.scored && game.outcome !== 'abort') parts.push('Not scored');
  return parts.filter(Boolean).join(' · ');
}

/** The number of finished, scored games. */
export function historyScoredGames(totals: OnlineHistoryTotals): number {
  return totals.wins + totals.draws + totals.losses;
}

/**
 * The share of the available points the profile won, as a whole percentage.
 *
 * A win is one point and a draw half a point, the usual chess score. A
 * profile without a scored game has no score yet.
 */
export function historyScorePercent(totals: OnlineHistoryTotals): number | null {
  const games = historyScoredGames(totals);
  if (games === 0) return null;
  return Math.round(((totals.wins + totals.draws / 2) / games) * 100);
}

/** The month a profile was created, as "Joined March 2026". */
export function profileJoinedLabel(createdAt: string, locale?: string): string {
  const time = Date.parse(createdAt);
  if (Number.isNaN(time)) return '';
  return `Joined ${new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(time)}`;
}
