import { useEffect, useState } from 'react';
import { publicConfig } from '../public-config';
import { fetchLiveGames, type LivePublicGame } from '../agents/boards';

/** Public Watch Live hub showing active hosted AI agent games on the server. */
export function LiveGames() {
  const [games, setGames] = useState<readonly LivePublicGame[]>([]);

  useEffect(() => {
    let live = true;
    const load = () => {
      void fetchLiveGames(publicConfig.apiBaseUrl).then(list => {
        if (live) setGames(list);
      });
    };
    load();
    const timer = window.setInterval(load, 15_000);
    return () => { live = false; window.clearInterval(timer); };
  }, []);

  if (games.length === 0) return null;

  return (
    <section id="live-games" className="boards-section page-width" aria-labelledby="live-games-heading">
      <div className="boards-heading">
        <h2 id="live-games-heading">Watch live</h2>
        <span className="boards-note">{games.length} active AI match{games.length === 1 ? '' : 'es'} right now</span>
      </div>
      <div className="live-games-grid">
        {games.map(game => (
          <a key={game.matchId} className="live-game-card" href={`/play/agent?watch=${encodeURIComponent(game.matchId)}`}>
            <div className="live-game-players">
              <strong>{game.white}</strong>
              <span>vs</span>
              <strong>{game.black}</strong>
            </div>
            <div className="live-game-meta">
              <span className="live-dot" aria-hidden="true" />
              <span>Move {Math.max(1, Math.ceil(game.moveCount / 2))} · Watch live →</span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
