import { useEffect, useState } from 'react';
import type { GameCheckpointV1, PlayerSelectionV1 } from '../storage/types.js';
import { BROWSER_ENGINES } from '../engines/browser.js';
import { engineSettings, isEngineSelection } from '../engines/local.js';
import { isAgentSelection } from '../agents/index.js';
import { detectOpening, formatOpening } from '../openings/index.js';
import { exportCheckpointPgn } from '../pgn/index.js';
import { captureReplay } from '../review/replay.js';
import type { GameReplay } from '../review/replay.js';
import type { MatchComposition } from './match-composition.js';
import { IconButton } from './Icon.js';
import './studio-pages.css';

function seatLabel(player: PlayerSelectionV1, side: 'white' | 'black'): string {
  if (player.kind === 'human') return side === 'white' ? 'White' : 'Black';
  if (isAgentSelection(player)) return player.modelRoutingId || 'Agent';
  if (isEngineSelection(player)) {
    const cfg = engineSettings(player);
    return `${BROWSER_ENGINES[cfg.engineId].name}${cfg.elo ? ` (${cfg.elo})` : ''}`;
  }
  return player.modelRoutingId;
}

function resultSummary(game: GameCheckpointV1): string {
  if (game.result.kind !== 'final') return 'In progress';
  if (game.result.winner === 'draw') return `Draw (${game.result.reason})`;
  return `${game.result.winner === 'white' ? 'White' : 'Black'} won (${game.result.reason})`;
}

export interface SavedGamesPageProps {
  readonly composition: MatchComposition;
  readonly activeGameId: string;
  readonly onClose: () => void;
  readonly onOpenGame: (gameId: string) => Promise<void>;
  readonly onReviewReplay: (replay: GameReplay) => void;
  readonly onMakeVideo: (replay: GameReplay) => void;
  readonly onAnalyzeGame: (game: GameCheckpointV1, players: { white: string; black: string }) => void;
}

export default function SavedGamesPage({
  composition, activeGameId, onClose, onOpenGame, onReviewReplay, onMakeVideo, onAnalyzeGame,
}: SavedGamesPageProps) {
  const [games, setGames] = useState<readonly GameCheckpointV1[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void composition.listSavedGames()
      .then(list => { if (active) setGames(list); })
      .catch(() => { if (active) setNotice('Could not read saved games from this device.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [composition]);

  const filtered = games.filter(game => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const white = seatLabel(game.selections.players.white, 'white').toLowerCase();
    const black = seatLabel(game.selections.players.black, 'black').toLowerCase();
    const opening = (formatOpening(detectOpening(game.rules.moves, game.rules.startingFen)) ?? '').toLowerCase();
    return white.includes(q) || black.includes(q) || opening.includes(q) || resultSummary(game).toLowerCase().includes(q);
  });

  const handleCopyPgn = (game: GameCheckpointV1) => {
    const players = {
      white: seatLabel(game.selections.players.white, 'white'),
      black: seatLabel(game.selections.players.black, 'black'),
    };
    const pgn = exportCheckpointPgn(game, players);
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(pgn)
        .then(() => setNotice('PGN copied to clipboard.'))
        .catch(() => setNotice('Could not copy PGN.'));
    }
  };

  const handleReplay = (game: GameCheckpointV1, mode: 'review' | 'video') => {
    try {
      const players = {
        white: seatLabel(game.selections.players.white, 'white'),
        black: seatLabel(game.selections.players.black, 'black'),
      };
      const replay = captureReplay(game, players);
      if (mode === 'review') onReviewReplay(replay);
      else onMakeVideo(replay);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : 'This game cannot be reviewed yet.');
    }
  };

  const handleDelete = async (gameId: string) => {
    if (gameId === activeGameId) { setNotice('Switch to another game before deleting the active board.'); return; }
    try {
      await composition.deleteSavedGame(gameId);
      setGames(current => current.filter(item => item.gameId !== gameId));
      setNotice('Saved game deleted.');
    } catch {
      setNotice('Could not delete this saved game.');
    }
  };

  return (
    <section className="focus-page studio-page" aria-label="Saved games">
      <div className="panel-heading studio-heading">
        <div>
          <h2>Saved games</h2>
          <p>Local games stored on this device. Resume, review, analyze, export PGN, or make a video.</p>
        </div>
        <IconButton icon="close" label="Close saved games" onClick={onClose} />
      </div>

      <div className="studio-card" style={{ marginBottom: 16 }}>
        <div className="studio-card-head">
          <input
            type="search"
            aria-label="Filter saved games"
            placeholder="Filter by player, opening, or result…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            style={{ flex: '1 1 240px' }}
          />
          <span className="studio-muted">{filtered.length} of {games.length} games</span>
        </div>
        {notice && <p className="studio-muted" role="status">{notice}</p>}
      </div>

      {loading ? (
        <p className="studio-muted">Loading saved games…</p>
      ) : filtered.length === 0 ? (
        <div className="studio-card"><p className="studio-muted">No saved local games found.</p></div>
      ) : (
        <div className="library-list">
          {filtered.map(game => {
            const white = seatLabel(game.selections.players.white, 'white');
            const black = seatLabel(game.selections.players.black, 'black');
            const opening = formatOpening(detectOpening(game.rules.moves, game.rules.startingFen));
            const updated = game.clocks.lastReconciledAtMs ? new Date(game.clocks.lastReconciledAtMs).toLocaleString() : '';
            const isActive = game.gameId === activeGameId;
            return (
              <article key={game.gameId} className="library-row" data-active={isActive || undefined}>
                <div className="library-info">
                  <strong>{white} vs {black}{isActive ? ' · Current' : ''}</strong>
                  <span className="library-meta">
                    {resultSummary(game)} · {game.rules.moves.length} plies{opening ? ` · ${opening}` : ''}{updated ? ` · ${updated}` : ''}
                  </span>
                </div>
                <div className="studio-actions">
                  {!isActive && <button type="button" className="button primary" onClick={() => void onOpenGame(game.gameId)}>Open</button>}
                  {game.result.kind === 'final' && game.rules.moves.length > 0 && (
                    <>
                      <button type="button" className="button secondary" onClick={() => handleReplay(game, 'review')}>Review</button>
                      <button type="button" className="button secondary" onClick={() => handleReplay(game, 'video')}>Video</button>
                    </>
                  )}
                  <button type="button" className="button quiet" onClick={() => onAnalyzeGame(game, { white, black })}>Analyze</button>
                  <button type="button" className="button quiet" onClick={() => handleCopyPgn(game)}>Copy PGN</button>
                  {!isActive && <button type="button" className="button quiet" onClick={() => void handleDelete(game.gameId)}>Delete</button>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
