import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { AGENT_CLIENTS } from '../agents/connect.js';
import type { AgentClient } from '../agents/connect.js';
import {
  LOCAL_REVIEW_MCP_ORIGIN,
  REVIEW_FOCUS_TOPICS,
  reviewClientSteps,
} from '../review/agent-session.js';
import type {
  CreatedReviewSession,
  ReviewComment,
  ReviewCommentTag,
  ReviewFocusTopic,
} from '../review/agent-session.js';
import type { MoveGrade } from '../review/grades.js';
import type { ReviewedMove } from '../review/review.js';
import { VerdictBadge } from './VerdictBadge.js';

const TAG_META: Readonly<Record<ReviewCommentTag, { label: string; tone: MoveGrade }>> = {
  insight: { label: 'Insight', tone: 'great' },
  praise: { label: 'Praise', tone: 'best' },
  warning: { label: 'Warning', tone: 'blunder' },
  plan: { label: 'Plan', tone: 'tricky' },
  question: { label: 'Question', tone: 'inaccuracy' },
  summary: { label: 'Summary', tone: 'brilliant' },
};

const CLIENT_SHORT_LABELS: Readonly<Record<AgentClient, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'claude-ai': 'claude.ai',
  chatgpt: 'ChatGPT',
  mcp: 'MCP',
};

/** Render **bold** and `notation` in calm editorial type without boxed inline pills. */
function formatEditorialText(text: string): ReactNode {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <span key={index} className="agent-notation">{part.slice(1, -1)}</span>;
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

function CopyAction({ label, value, emphasis = 'secondary' }: {
  readonly label: string;
  readonly value: string;
  readonly emphasis?: 'primary' | 'secondary' | 'quiet';
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = window.setTimeout(() => setState('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [state]);

  function copy(): void {
    const write = navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('No clipboard'));
    void write.then(() => setState('copied'), () => setState('failed'));
  }

  return (
    <>
      <button type="button" className={`button ${emphasis} agent-inline-btn`} onClick={copy}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'failed' && <pre className="agent-well agent-copy-fallback" tabIndex={0}>{value}</pre>}
    </>
  );
}

export interface AgentReviewPanelProps {
  readonly moves: readonly ReviewedMove[];
  readonly currentPly: number;
  readonly session: CreatedReviewSession | null;
  readonly creating: boolean;
  readonly error: string;
  readonly apiOrigin: string;
  readonly onApiOriginChange: (origin: string) => void;
  readonly focusTopic: ReviewFocusTopic;
  readonly onFocusTopicChange: (topic: ReviewFocusTopic) => void;
  readonly initialNote: string;
  readonly onInitialNoteChange: (note: string) => void;
  readonly followCoach: boolean;
  readonly onFollowCoachChange: (follow: boolean) => void;
  readonly activeCommentId: string | null;
  readonly showingCoachDrawings: boolean;
  readonly sendingMessage: boolean;
  readonly briefCopied: boolean;
  readonly onStartSession: () => void;
  readonly onCopyBrief: () => void;
  readonly onSendMessage: (text: string) => void;
  readonly onEndSession: () => void;
  readonly onSelectComment: (comment: ReviewComment) => void;
  readonly onJumpToCoach: () => void;
}

export function AgentReviewPanel({
  moves,
  currentPly,
  session,
  creating,
  error,
  apiOrigin,
  onApiOriginChange,
  focusTopic,
  onFocusTopicChange,
  initialNote,
  onInitialNoteChange,
  followCoach,
  onFollowCoachChange,
  activeCommentId,
  showingCoachDrawings,
  sendingMessage,
  briefCopied,
  onStartSession,
  onCopyBrief,
  onSendMessage,
  onEndSession,
  onSelectComment,
  onJumpToCoach,
}: AgentReviewPanelProps) {
  const [client, setClient] = useState<AgentClient>('claude-code');
  const [showSetupWhileLive, setShowSetupWhileLive] = useState(false);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [draft, setDraft] = useState('');
  const timelineRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(0);

  const commentCount = session?.state.comments.length ?? 0;
  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const grew = commentCount > prevCountRef.current;
    prevCountRef.current = commentCount;
    if (!grew || commentCount === 0) return;
    // Scroll only inside the timeline container when it genuinely overflows, never clipping the first entry.
    if (el.scrollHeight > el.clientHeight + 8) {
      el.scrollTop = el.scrollHeight - el.clientHeight;
    }
  }, [commentCount]);

  const currentMove = currentPly > 0 ? moves[currentPly - 1] : undefined;

  function submitDraft(event: FormEvent): void {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sendingMessage) return;
    onSendMessage(trimmed);
    setDraft('');
  }

  // State A: Setup — flush sections inside the shared inspector frame.
  if (!session) {
    const serverOpen = showServerConfig || Boolean(error);
    return (
      <div className="agent-body">
        <div className="agent-section">
          <h3>Agent review</h3>
          <p className="agent-subcopy">
            Share Stockfish’s analysis over MCP so Claude Code, Codex, or Cursor can step through moves and annotate the board live.
          </p>
        </div>

        <div className="agent-section agent-form-rows">
          <div className="agent-row-field">
            <span className="agent-label">Focus</span>
            <div className="agent-choice-strip" role="group" aria-label="Coaching focus">
              {REVIEW_FOCUS_TOPICS.map(topic => (
                <button
                  key={topic}
                  type="button"
                  className="agent-choice-btn"
                  aria-pressed={focusTopic === topic}
                  onClick={() => onFocusTopicChange(topic)}
                >
                  {topic}
                </button>
              ))}
            </div>
          </div>

          <label className="agent-row-field">
            <span className="agent-label-line">
              <span className="agent-label">Note</span>
              <span className="agent-optional">Optional</span>
            </span>
            <input
              type="text"
              className="agent-input"
              value={initialNote}
              maxLength={400}
              placeholder={currentMove ? `Ask about ${currentMove.label}` : 'Ask about a move or position'}
              onChange={event => onInitialNoteChange(event.target.value)}
            />
          </label>

          {error && (
            <div className="agent-alert" role="alert">
              <p>{error}</p>
              <p className="agent-alert-hint">
                Run <span className="agent-mono">go run ./cmd/review-mcp</span> locally or switch to{' '}
                <button type="button" className="agent-text-btn" onClick={() => onApiOriginChange(LOCAL_REVIEW_MCP_ORIGIN)}>
                  {LOCAL_REVIEW_MCP_ORIGIN}
                </button>.
              </p>
            </div>
          )}
        </div>

        <div className="agent-section agent-footer-bar">
          <button type="button" className="button primary agent-start-btn" disabled={creating} onClick={onStartSession}>
            {creating ? 'Starting…' : 'Start live review'}
          </button>
          <div className="agent-footer-links">
            <button type="button" className="agent-text-btn" onClick={onCopyBrief}>
              {briefCopied ? 'Brief copied' : 'Copy brief'}
            </button>
            <button type="button" className="agent-text-btn" onClick={() => setShowServerConfig(open => !open)}>
              {serverOpen ? 'Hide server' : 'Server'}
            </button>
          </div>
        </div>

        {serverOpen && (
          <div className="agent-section agent-server-row">
            <label className="agent-row-field">
              <span className="agent-label">MCP server origin</span>
              <div className="agent-origin-bar">
                <input
                  type="url"
                  className="agent-input"
                  value={apiOrigin}
                  placeholder="https://chess.khalil.mageed.net"
                  onChange={event => onApiOriginChange(event.target.value)}
                />
                <button
                  type="button"
                  className="button secondary agent-inline-btn"
                  onClick={() => onApiOriginChange(LOCAL_REVIEW_MCP_ORIGIN)}
                >
                  Local
                </button>
              </div>
            </label>
            <p className="agent-hint">Local command: <span className="agent-mono">go run ./cmd/review-mcp</span></p>
          </div>
        )}
      </div>
    );
  }

  const { state } = session;
  const isWaiting = !state.coachConnected;
  const showingSetup = isWaiting || showSetupWhileLive;
  const steps = reviewClientSteps(client, session.mcpEndpoint, session.agentToken, {
    focusTopic: state.focusTopic || focusTopic,
    initialNote,
  });
  const coachMove = state.coachPly > 0 ? moves[state.coachPly - 1] : undefined;
  const coachDiverged = state.coachConnected && state.coachPly !== currentPly;

  // State B: Waiting / Connect — calm underline client switcher & 2 numbered rows.
  if (showingSetup) {
    return (
      <div className="agent-body">
        <div className="agent-head">
          <span className="agent-status">
            <span className={`agent-dot ${state.coachConnected ? 'live' : 'waiting'}`} aria-hidden="true" />
            <strong>{state.coachConnected ? (state.coachName ?? 'Agent') : 'Waiting for agent'}</strong>
          </span>
          <div className="agent-head-actions">
            {state.coachConnected && (
              <button type="button" className="agent-text-btn" onClick={() => setShowSetupWhileLive(false)}>
                Back
              </button>
            )}
            <button type="button" className="agent-text-btn agent-text-danger" onClick={onEndSession}>
              End
            </button>
          </div>
        </div>

        <div className="agent-client-strip" role="tablist" aria-label="Coding agent client">
          {AGENT_CLIENTS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={client === entry.id}
              className="agent-client-tab"
              onClick={() => setClient(entry.id)}
            >
              {CLIENT_SHORT_LABELS[entry.id]}
            </button>
          ))}
        </div>

        <ol className="agent-step-rows">
          {steps.map(step => (
            <li key={step.stepNumber} className="agent-step-row">
              <div className="agent-step-line">
                <span className="agent-step-index" aria-hidden="true">{step.stepNumber}</span>
                <span className="agent-step-label">{step.title}</span>
                <CopyAction
                  label={step.copyLabel}
                  value={step.copyValue}
                  emphasis={step.stepNumber === 2 ? 'primary' : 'secondary'}
                />
              </div>
              {step.preview && <pre className="agent-well">{step.preview}</pre>}
              {step.stepNumber === 2 && (
                <details className="agent-disclosure">
                  <summary>Show prompt</summary>
                  <pre className="agent-well">{step.copyValue}</pre>
                </details>
              )}
            </li>
          ))}
        </ol>

        <div className="agent-section agent-connect-foot">
          <p className="agent-hint">
            Keep your review token private. Opens live once your agent calls <span className="agent-mono">join_review</span>.
          </p>
        </div>
      </div>
    );
  }

  // State C: Live Coaching Ledger — hairline-divided move-anchored editorial notes.
  return (
    <div className="agent-body agent-live-body">
      <div className="agent-head">
        <span className="agent-status">
          <span className={`agent-dot ${state.status === 'ended' ? 'ended' : 'live'}`} aria-hidden="true" />
          <strong>{state.coachName ?? 'Agent'}</strong>
          {state.status === 'ended' && <span className="agent-head-muted">Finished</span>}
        </span>
        <div className="agent-head-actions">
          {state.status !== 'ended' && (
            <button
              type="button"
              className={`agent-text-btn ${followCoach ? 'is-on' : ''}`}
              aria-pressed={followCoach}
              title="Move the board automatically when the agent focuses a ply"
              onClick={() => onFollowCoachChange(!followCoach)}
            >
              {followCoach ? 'Sync: on' : 'Sync: off'}
            </button>
          )}
          <button type="button" className="agent-text-btn" onClick={() => setShowSetupWhileLive(true)}>
            Setup
          </button>
          <button type="button" className="agent-text-btn agent-text-danger" onClick={onEndSession}>
            End
          </button>
        </div>
      </div>

      {coachDiverged && state.status !== 'ended' && (
        <div className="agent-sync-bar" role="status">
          <span>{state.coachName ?? 'Agent'} is on <strong>{coachMove ? coachMove.label : 'Start'}</strong></span>
          <button type="button" className="agent-text-btn is-on" onClick={onJumpToCoach}>
            Jump there
          </button>
        </div>
      )}

      <div ref={timelineRef} className="agent-timeline" role="log" aria-label="Agent review comments" aria-live="polite">
        {state.comments.length === 0 && (
          <div className="agent-empty-row">
            {state.coachName ?? 'Your agent'} joined and is reading Stockfish’s analysis…
          </div>
        )}

        {state.comments.map(comment => {
          const move = comment.ply > 0 ? moves[comment.ply - 1] : undefined;
          const isPlayer = comment.author === 'player';
          const tagMeta = comment.tag ? TAG_META[comment.tag] : undefined;
          const hasDrawings = Boolean((comment.arrows && comment.arrows.length > 0) || (comment.highlights && comment.highlights.length > 0));
          const isCurrent = activeCommentId === comment.id || (comment.ply === currentPly && comment.ply > 0 && !isPlayer);
          const marksActive = hasDrawings && showingCoachDrawings && (activeCommentId === comment.id || (!activeCommentId && state.annotations?.ply === comment.ply && currentPly === comment.ply));

          if (isPlayer) {
            return (
              <div key={comment.id} className="agent-entry agent-entry-player">
                <div className="agent-player-quote">
                  <div className="agent-entry-meta">
                    <span className="agent-entry-author">You</span>
                    <span className="agent-entry-sep" aria-hidden="true">·</span>
                    <span>{move ? move.label : 'General'}</span>
                  </div>
                  <p className="agent-entry-prose">{comment.text}</p>
                </div>
              </div>
            );
          }

          return (
            <article key={comment.id} className={`agent-entry ${isCurrent ? 'is-current' : ''}`}>
              <div className="agent-entry-meta">
                <button
                  type="button"
                  className="agent-move-link"
                  onClick={() => onSelectComment(comment)}
                  title={move ? `Show ${move.label} on board` : 'Show starting position'}
                >
                  {move && <VerdictBadge grade={move.grade} size="sm" />}
                  <span>{move ? move.label : 'Overview'}</span>
                </button>
                {tagMeta && (
                  <>
                    <span className="agent-entry-sep" aria-hidden="true">·</span>
                    <span className="agent-kind-word" data-grade={tagMeta.tone}>{tagMeta.label}</span>
                  </>
                )}
                {hasDrawings && (
                  <button
                    type="button"
                    className={`agent-drawing-link ${marksActive ? 'is-active' : ''}`}
                    onClick={() => onSelectComment(comment)}
                  >
                    {marksActive ? 'On board' : 'Show marks'}
                  </button>
                )}
              </div>

              <p className="agent-entry-prose">{formatEditorialText(comment.text)}</p>

              {comment.suggestedLine && (
                <div className="agent-well agent-line-row">
                  <span className="agent-line-key">Line</span>
                  <span className="agent-mono">{comment.suggestedLine}</span>
                </div>
              )}
            </article>
          );
        })}

        {(state.summary || (state.takeaways && state.takeaways.length > 0)) && (
          <div className="agent-entry agent-takeaways">
            <h4 className="agent-takeaways-title">Takeaways</h4>
            {state.summary && <p className="agent-entry-prose">{formatEditorialText(state.summary)}</p>}
            {state.takeaways && state.takeaways.length > 0 && (
              <ul className="agent-takeaways-items">
                {state.takeaways.map((item, idx) => (
                  <li key={idx}>{formatEditorialText(item)}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {error && <p className="agent-inline-error" role="alert">{error}</p>}

      {state.status !== 'ended' && (
        <form className="agent-composer-row" onSubmit={submitDraft}>
          <input
            type="text"
            className="agent-composer-field"
            value={draft}
            maxLength={1200}
            disabled={sendingMessage}
            aria-label={currentMove ? `Ask coach about ${currentMove.label}` : 'Ask coach a question'}
            placeholder={currentMove ? `Ask about ${currentMove.label}…` : 'Ask about this game…'}
            onChange={event => setDraft(event.target.value)}
          />
          <button
            type="submit"
            className="button primary agent-send-btn"
            disabled={sendingMessage || !draft.trim()}
          >
            Send
          </button>
        </form>
      )}
    </div>
  );
}
