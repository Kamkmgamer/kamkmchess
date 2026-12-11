/**
 * The game history of a profile: the totals and the finished games.
 *
 * The profile page and the history section of online play render the same
 * pieces, so a player reads their record the same way everywhere. A finished
 * game opens in the review, inside the app, instead of as raw data.
 */
import { lazy, Suspense } from 'react';
import type { OnlineHistoryEntry, OnlineHistoryTotals } from '../online/history.js';
import type { RecapInput } from './RecapPage.js';
import type { ProfileHistoryRead } from './use-profile-history.js';
import { historyDateLabel, historyKindLabel, historyOutcomeLabel, historyScorePercent, historyScoredGames } from './profile-history.js';
import './profile-history.css';

const GameReviewPage = lazy(() => import('./GameReviewPage.js'));

/** The totals of a profile: games, wins, draws, losses and score. */
export function ProfileStats({ totals }: { readonly totals: OnlineHistoryTotals }) {
  const games = historyScoredGames(totals);
  const score = historyScorePercent(totals);
  return <div className="profile-stats">
    <dl className="profile-stat-grid">
      <div><dt>Games</dt><dd>{games}</dd></div>
      <div data-outcome="win"><dt>Wins</dt><dd>{totals.wins}</dd></div>
      <div data-outcome="draw"><dt>Draws</dt><dd>{totals.draws}</dd></div>
      <div data-outcome="loss"><dt>Losses</dt><dd>{totals.losses}</dd></div>
      <div><dt>Score</dt><dd>{score === null ? '–' : `${score}%`}</dd></div>
    </dl>
    {games > 0 && <div className="profile-stat-bar" aria-hidden="true">
      {totals.wins > 0 && <span data-outcome="win" style={{ flexGrow: totals.wins }} />}
      {totals.draws > 0 && <span data-outcome="draw" style={{ flexGrow: totals.draws }} />}
      {totals.losses > 0 && <span data-outcome="loss" style={{ flexGrow: totals.losses }} />}
    </div>}
    {totals.aborts > 0 && <p className="profile-stat-note">{totals.aborts} aborted game{totals.aborts === 1 ? '' : 's'} not scored.</p>}
  </div>;
}

/** The finished games of a profile, newest first. */
export function ProfileGameList({ games, onReview, opening = null, label = 'Game history', now }: {
  readonly games: readonly OnlineHistoryEntry[];
  /** Opens a finished game in the review. */
  readonly onReview?: (game: OnlineHistoryEntry) => void;
  /** The game that is being opened. */
  readonly opening?: string | null;
  readonly label?: string;
  readonly now?: number;
}) {
  if (games.length === 0) return null;
  return <ul className="profile-games" aria-label={label}>
    {games.map(game => <li key={game.matchId} className="profile-game" data-outcome={game.outcome}>
      <span className="profile-game-outcome">{historyOutcomeLabel(game.outcome)}</span>
      <span className="profile-game-text">
        <strong title={game.opponentLabel}>{game.opponentLabel}</strong>
        <span className="profile-game-meta">
          {historyKindLabel(game.gameKind)}
          {' · '}
          <time dateTime={game.completedAt}>{historyDateLabel(game.completedAt, now)}</time>
          {!game.scored && game.outcome !== 'abort' ? ' · Not scored' : ''}
        </span>
      </span>
      {onReview && game.outcome !== 'abort' && <button className="button quiet profile-game-review" type="button"
        aria-label={`Review the game against ${game.opponentLabel}`} disabled={opening !== null}
        onClick={() => onReview(game)}>{opening === game.matchId ? 'Opening…' : 'Review'}</button>}
    </li>)}
  </ul>;
}

/**
 * The record and the games of one profile, with their loading states.
 *
 * The section never shows another profile's games: the read is keyed by the
 * profile, so a late answer is dropped.
 */
export function ProfileHistorySection({ read, onReview, opening, reviewError, emptyText, heading = 'Games' }: {
  readonly read: ProfileHistoryRead;
  readonly onReview?: (game: OnlineHistoryEntry) => void;
  readonly opening?: string | null;
  readonly reviewError?: string;
  /** What to say while the profile has no finished game. */
  readonly emptyText: string;
  readonly heading?: string;
}) {
  return <section className="profile-history" aria-label={heading}>
    <h3>{heading}</h3>
    {read.status === 'loading' && <p className="profile-history-note" role="status">Loading your games…</p>}
    {read.status === 'error' && <div className="profile-history-note">
      <p role="alert">{read.error}</p>
      <button className="button secondary" type="button" onClick={read.retry}>Try again</button>
    </div>}
    {read.history && <>
      <ProfileStats totals={read.history.totals} />
      {read.history.games.length === 0
        ? <p className="profile-history-note">{emptyText}</p>
        : <ProfileGameList games={read.history.games} {...(onReview ? { onReview } : {})} opening={opening ?? null} />}
    </>}
    {reviewError && <p className="online-error" role="alert">{reviewError}</p>}
  </section>;
}

/** The review of a published game, loaded on demand. */
export function PublicGameReviewPage({ input, onClose }: { readonly input: RecapInput; readonly onClose: () => void }) {
  return <Suspense fallback={<p role="status">Loading game…</p>}><GameReviewPage input={input} onClose={onClose} /></Suspense>;
}
