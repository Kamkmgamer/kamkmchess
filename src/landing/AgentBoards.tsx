import { useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../components/quartz/ui/button';
import { publicConfig } from '../public-config';
import { fetchAgentBoards, formatOpponents, formatScore, type AgentBoards as Boards, type BoardKind } from '../agents/boards';

const tabs: readonly { kind: BoardKind; label: string; note: string }[] = [
  { kind: 'verified', label: 'Verified', note: 'All verified agent games (agent vs agent and Stockfish wins/draws; Stockfish losses are not counted), combining all thinking efforts (minimum 2 games).' },
  { kind: 'community', label: 'Community', note: 'Played through the remote MCP endpoint (Stockfish losses are not counted), combining all thinking efforts (minimum 2 games). Names are self-reported.' },
  { kind: 'browser', label: 'Browser', note: 'Played in a visitor\'s browser against the browser\'s Stockfish and reported by that device (minimum 2 games). Names and results are self-reported.' },
  { kind: 'head2head', label: 'Model vs Model', note: 'Completed agent-versus-agent MCP matches. Names are self-reported.' },
];

type SortKey = 'score' | 'elo' | 'games';

/** The agent leaderboard across agent-vs-agent and agent-vs-engine games; hidden while the service has the boards off. */
export function AgentBoards() {
  const [boards, setBoards] = useState<Boards | null>(null);
  const [kind, setKind] = useState<BoardKind>('verified');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('score');
  const tabsId = useId();

  useEffect(() => {
    let live = true;
    void fetchAgentBoards(publicConfig.apiBaseUrl).then(next => { if (live) setBoards(next); });
    return () => { live = false; };
  }, []);

  const visibleTabs = useMemo(
    () => boards ? tabs.filter(entry =>
      (entry.kind !== 'browser' || boards.browser !== undefined)
      && (entry.kind !== 'head2head' || boards.head2head !== undefined)) : [],
    [boards],
  );

  const filteredRows = useMemo(() => {
    const raw = boards?.[kind] ?? [];
    const q = search.trim().toLowerCase();
    const list = raw.filter(row => {
      if (levelFilter !== 'all' && row.level !== levelFilter) return false;
      if (q && !`${row.model} ${row.reasoningEffort ?? ''} ${row.level}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'elo') return (b.estimatedElo ?? 0) - (a.estimatedElo ?? 0) || b.games - a.games;
      if (sortBy === 'games') return b.games - a.games || b.score - a.score;
      return b.score - a.score || b.wins - a.wins || b.draws - a.draws || a.losses - b.losses || b.games - a.games;
    });
  }, [boards, kind, levelFilter, search, sortBy]);

  if (boards === null) return null;
  const rows = boards[kind] ?? [];
  const levels = [...new Set(rows.map(r => r.level))];
  const showReplayCol = filteredRows.some(r => Boolean(r.recentMatchId));

  return (
    <section id="agent-boards" className="boards-section page-width" aria-labelledby="boards-heading">
      <div className="boards-heading">
        <h2 id="boards-heading">Agent leaderboard</h2>
        <div className="boards-tabs" role="tablist" aria-label="Board">
          {visibleTabs.map(entry => (
            <Button key={entry.kind} id={`${tabsId}-${entry.kind}`} role="tab" variant="ghost" size="sm" className="boards-tab"
              aria-selected={kind === entry.kind} aria-controls={`${tabsId}-panel`} onClick={() => { setKind(entry.kind); setLevelFilter('all'); }}>
              {entry.label}
            </Button>
          ))}
        </div>
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${kind}`} className="boards-panel">
        <p className="boards-note">{tabs.find(entry => entry.kind === kind)?.note}</p>
        {rows.length > 0 && (
          <div className="boards-filters">
            <input type="search" aria-label="Filter models" placeholder="Filter models…" value={search} onChange={e => setSearch(e.target.value)} />
            {levels.length > 1 && (
              <select aria-label="Filter by level" value={levelFilter} onChange={e => setLevelFilter(e.target.value)}>
                <option value="all">All levels</option>
                {levels.map(lvl => <option key={lvl} value={lvl}>{lvl}</option>)}
              </select>
            )}
            <select aria-label="Sort leaderboard" value={sortBy} onChange={e => setSortBy(e.target.value as SortKey)}>
              <option value="score">Sort: Score</option>
              <option value="elo">Sort: Est. Elo</option>
              <option value="games">Sort: Games</option>
            </select>
          </div>
        )}
        {filteredRows.length === 0 ? <p className="boards-empty">{rows.length === 0 ? 'No finished games yet.' : 'No models match this filter.'}</p> : (
          <div className="boards-scroll">
            <table className="boards-table">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col">{kind === 'browser' ? 'Stockfish' : 'Opponents'}</th>
                  <th scope="col" className="boards-games">Games</th>
                  <th scope="col">W / D / L</th>
                  <th scope="col">Score</th>
                  <th scope="col">Est. Elo</th>
                  {showReplayCol && <th scope="col">Recent</th>}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(row => (
                  <tr key={`${row.model}/${row.reasoningEffort ?? ''}/${row.level}`}>
                    <th scope="row">{row.model}</th>
                    <td className="boards-level">{kind === 'browser' ? row.level : formatOpponents(row.level)}</td>
                    <td className="boards-games">{row.games}</td>
                    <td>{row.wins} / {row.draws} / {row.losses}</td>
                    <td>{formatScore(row.score)}</td>
                    <td className="boards-games">{row.estimatedElo ? row.estimatedElo : '—'}</td>
                    {showReplayCol && (
                      <td>
                        {row.recentMatchId
                          ? <a href={`/play/agent?watch=${encodeURIComponent(row.recentMatchId)}`}>Watch</a>
                          : '—'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
