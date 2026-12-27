import { useMemo, useState } from 'react';
import { inspectModelMind } from '../history-cost/inspector.js';
import type { GenerationJournalV1 } from '../integration/generation-runner.js';
import type { AppliedMoveV1 } from '../storage/types.js';
import './studio-pages.css';

export interface ModelMindPanelProps {
  readonly journal: GenerationJournalV1 | null;
  readonly moves: readonly AppliedMoveV1[];
  readonly rawText: string;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

/** Structured per-move inspector for AI plans, reasoning traces, tokens, latency, and raw archive. */
export function ModelMindPanel({ journal, moves, rawText }: ModelMindPanelProps) {
  const [view, setView] = useState<'structured' | 'raw'>('structured');
  const [showDiscarded, setShowDiscarded] = useState(false);
  const { entries, summary } = useMemo(() => inspectModelMind(journal, moves), [journal, moves]);
  const visible = useMemo(
    () => entries.filter(entry => showDiscarded || !entry.discarded),
    [entries, showDiscarded],
  );

  if (entries.length === 0) {
    return <pre className="archive-page">{rawText || 'No conversation yet.'}</pre>;
  }

  return (
    <div className="archive-page mind-inspector">
      <div className="mind-tabs-bar">
        <div className="mind-tabs" role="tablist" aria-label="Archive view">
          <button type="button" role="tab" className="mind-tab" aria-selected={view === 'structured'} onClick={() => setView('structured')}>Model Mind</button>
          <button type="button" role="tab" className="mind-tab" aria-selected={view === 'raw'} onClick={() => setView('raw')}>Raw transcript</button>
        </div>
        {view === 'structured' && entries.some(e => e.discarded) && (
          <label className="mind-toggle">
            <input type="checkbox" checked={showDiscarded} onChange={e => setShowDiscarded(e.target.checked)} />
            Show undone turns
          </label>
        )}
      </div>

      {view === 'raw' ? (
        <pre className="mind-raw-well">{rawText || 'No conversation yet.'}</pre>
      ) : (
        <>
          <div className="mind-summary">
            <div className="mind-stat"><span>AI turns</span><strong>{summary.turns}</strong></div>
            <div className="mind-stat"><span>Input tokens</span><strong>{formatTokens(summary.totalInputTokens)}{summary.totalCachedTokens > 0 ? ` (${formatTokens(summary.totalCachedTokens)} cached)` : ''}</strong></div>
            <div className="mind-stat"><span>Output tokens</span><strong>{formatTokens(summary.totalOutputTokens)}</strong></div>
            <div className="mind-stat"><span>Avg latency</span><strong>{formatDuration(summary.averageLatencyMs)}</strong></div>
            <div className="mind-stat"><span>Retries</span><strong>{summary.retries}</strong></div>
            {summary.totalEstimatedCostUsd !== null && (
              <div className="mind-stat"><span>Est. cost</span><strong>${summary.totalEstimatedCostUsd.toFixed(4)}</strong></div>
            )}
          </div>

          <div className="mind-list">
            {visible.map(entry => (
              <article key={entry.id} className="mind-entry" data-discarded={entry.discarded || undefined}>
                <div className="mind-entry-head">
                  <strong className="mind-entry-title">
                    {entry.ply !== null ? `#${entry.ply} ` : ''}
                    {entry.side === 'white' ? 'White' : entry.side === 'black' ? 'Black' : 'Model'}
                    {entry.moveSan ? ` · ${entry.moveSan}` : entry.moveUci ? ` · ${entry.moveUci}` : ''}
                    {entry.discarded ? ' · Undone' : ''}
                  </strong>
                  <div className="mind-entry-meta">
                    {entry.model && <span>{entry.model}</span>}
                    {entry.latencyMs !== null && <span>{formatDuration(entry.latencyMs)}</span>}
                    {(entry.inputTokens > 0 || entry.outputTokens > 0) && (
                      <span>{formatTokens(entry.inputTokens)} in / {formatTokens(entry.outputTokens)} out</span>
                    )}
                    {entry.estimatedCostUsd !== null && <span>${entry.estimatedCostUsd.toFixed(4)}</span>}
                  </div>
                </div>
                {entry.plan && <p className="mind-plan">{entry.plan}</p>}
                {entry.reasoning && (
                  <details className="mind-reasoning">
                    <summary>Reasoning trace ({entry.reasoning.length} chars)</summary>
                    <pre>{entry.reasoning}</pre>
                  </details>
                )}
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
