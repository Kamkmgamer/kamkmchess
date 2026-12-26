import type { ReactNode } from 'react';
import { Icon } from './Icon.js';
import type { IconName } from './Icon.js';
import type { ResultAnnouncement, ResultTone } from './game-result.js';

const GLYPHS: Record<ResultTone, IconName> = { win: 'trophy', loss: 'flag', draw: 'handshake', neutral: 'trophy' };

/**
 * Sits at the top of the moves sidebar once a game is final. The live region in App announces
 * the result, so the card carries no aria-live of its own.
 */
export function GameResultCard({ result, onNewGame, onMakeVideo, onReview, onReport, reported, newGameLabel = 'New game', children }: {
  readonly result: ResultAnnouncement;
  readonly onNewGame: () => void;
  /** The label of the primary action; an online game offers a rematch here. */
  readonly newGameLabel?: string;
  /** Further actions after the built-in ones. */
  readonly children?: ReactNode;
  readonly onMakeVideo?: () => void;
  readonly onReview?: () => void;
  /** Offered for a finished model seat against the browser's engine: the click reports the result to the agent leaderboard. */
  readonly onReport?: () => void;
  readonly reported?: boolean;
}) {
  return <section className="game-result-card" data-tone={result.tone} data-video={onMakeVideo ? 'true' : undefined} aria-label="Game result">
    <div className="game-result-summary">
      <span className="game-result-glyph"><Icon name={GLYPHS[result.tone]} /></span>
      <div className="game-result-text">
        <strong className="game-result-headline">{result.headline}</strong>
        {result.detail && <span className="game-result-detail">{result.detail}</span>}
      </div>
    </div>
    <div className="game-result-actions"><button className="button primary game-result-new" type="button" onClick={onNewGame}>{newGameLabel}</button>
      {onReview && <button className="button secondary" type="button" onClick={onReview}>Review game</button>}
      {onMakeVideo && <button className="button secondary" type="button" onClick={onMakeVideo}>Make a video about it</button>}
      {onReport && <button className="button quiet" type="button" onClick={onReport} disabled={reported}>{reported ? 'On the agent leaderboard' : 'Add to agent leaderboard'}</button>}
      {children}
    </div>
  </section>;
}
