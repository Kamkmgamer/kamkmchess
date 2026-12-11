import type { ReactNode } from 'react';
import { Icon } from './Icon.js';
import type { IconName } from './Icon.js';
import type { ResultAnnouncement, ResultTone } from './game-result.js';

const GLYPHS: Record<ResultTone, IconName> = { win: 'trophy', loss: 'flag', draw: 'handshake', neutral: 'trophy' };

/**
 * Sits at the top of the moves sidebar once a game is final. The live region in App announces
 * the result, so the card carries no aria-live of its own.
 */
export function GameResultCard({ result, onNewGame, newGameLabel = 'New game', onMakeVideo, onReview, onReport, reported, children }: {
  readonly result: ResultAnnouncement;
  readonly onNewGame: () => void;
  readonly newGameLabel?: string;
  readonly onMakeVideo?: () => void;
  readonly onReview?: () => void;
  /** Offered for a finished model seat against the browser's engine: the click reports the result to the agent leaderboard. */
  readonly onReport?: () => void;
  readonly reported?: boolean;
  /** Further actions of this kind of game, such as a rematch. They sit after the new game action. */
  readonly children?: ReactNode;
}) {
  return <section className="game-result-card" data-tone={result.tone} data-video={onMakeVideo ? 'true' : undefined} aria-label="Game result">
    <div className="game-result-summary">
      <span className="game-result-glyph"><Icon name={GLYPHS[result.tone]} /></span>
      <div className="game-result-text">
        <strong className="game-result-headline">{result.headline}</strong>
        {result.detail && <span className="game-result-detail">{result.detail}</span>}
      </div>
    </div>
    <div className="game-result-actions">{children}<button className={`button ${children ? 'secondary' : 'primary'} game-result-new`} type="button" onClick={onNewGame}>{newGameLabel}</button>
      {onReview && <button className="button secondary" type="button" onClick={onReview}>Review game</button>}
      {onMakeVideo && <button className="button secondary" type="button" onClick={onMakeVideo}>Make a video about it</button>}
      {onReport && <button className="button quiet" type="button" onClick={onReport} disabled={reported}>{reported ? 'On the agent leaderboard' : 'Add to agent leaderboard'}</button>}
    </div>
  </section>;
}
