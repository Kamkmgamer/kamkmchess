import { useEffect, useMemo, useRef, useState } from 'react';
import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import type { CoordinateMove } from '../rules/index.js';
import { coordinateText } from '../review/replay.js';
import { formatEvaluation, whiteEvaluationPercent } from '../engines/uci-score.js';
import type { EvaluationScore } from '../engines/uci-score.js';
import { GRADE_LABELS, REPORT_CARD_GRADES } from '../review/grades.js';
import type { MoveGrade } from '../review/grades.js';
import { reviewGame } from '../review/review.js';
import type { GameReview, ReviewedMove, ReviewProgress } from '../review/review.js';
import { buildEvalSeries, computeReviewMetrics } from '../review/metrics.js';
import type { GamePhase } from '../review/metrics.js';
import { explainMoveWithAi, listCoachModels } from '../review/coach.js';
import type { CoachModelChoice } from '../review/coach.js';
import {
  annotationsToAutoShapes,
  buildOfflineReviewBrief,
  buildReviewPayload,
  closeReviewSession,
  createReviewSession,
  defaultReviewApiOrigin,
  pollReviewSession,
  sendPlayerReviewMessage,
  syncPlayerReviewFocus,
} from '../review/agent-session.js';
import type {
  CreatedReviewSession,
  ReviewAnnotations,
  ReviewComment,
  ReviewFocusTopic,
} from '../review/agent-session.js';
import { detectOpening, formatOpening } from '../openings/index.js';
import { exportReplayPgn } from '../pgn/index.js';
import { saveBlundersFromReview } from '../puzzles/store.js';
import type { ConnectionNamespace, ConnectionStore } from '../providers/connections/index.js';
import { AgentReviewPanel } from './AgentReviewPanel.js';
import { ChessBoard } from './ChessBoard.js';
import type { BoardAutoShape } from './ChessBoard.js';
import { EvaluationChart } from './EvaluationChart.js';
import { IconButton } from './Icon.js';
import { VerdictBadge, VerdictGlyph } from './VerdictBadge.js';
import type { RecapInput } from './RecapPage.js';
import './game-review.css';

const ISSUES: readonly MoveGrade[] = ['blunder', 'miss', 'mistake', 'inaccuracy'];
const KEY_MOMENTS: readonly MoveGrade[] = ['brilliant', 'great', 'tricky', 'miss', 'blunder', 'mistake', 'inaccuracy'];
const CORE_REPORT_GRADES = new Set<MoveGrade>(['brilliant', 'great', 'best', 'inaccuracy', 'mistake', 'miss', 'blunder']);
const PHASES: readonly { readonly id: GamePhase; readonly label: string }[] = [
  { id: 'opening', label: 'Opening' },
  { id: 'middlegame', label: 'Middlegame' },
  { id: 'endgame', label: 'Endgame' },
];

/** Translate the engine's legal coordinate line into readable chess notation. */
function continuation(move: ReviewedMove, line: readonly string[]): string {
  let position = parsePosition(move.fenBefore);
  const notation: string[] = [];
  for (const uci of line.slice(0, 6)) {
    const candidate = legalMoves(position).find(item => coordinateText(item) === uci);
    if (!candidate) break;
    const next = applyCoordinateMove(position, candidate);
    notation.push(`${position.fullmoveNumber}${position.sideToMove === 'w' ? '.' : '...'}${next.san}`);
    position = next.position;
  }
  return notation.join(' ');
}

function evalScoreForMove(move: ReviewedMove): EvaluationScore {
  const sign = move.side === 'white' ? 1 : -1;
  if (move.playedScore.kind === 'cp') return { kind: 'cp', value: move.playedScore.value * sign };
  const winner: 'white' | 'black' = (move.playedScore.value > 0) === (move.side === 'white') ? 'white' : 'black';
  return { kind: 'mate', value: move.playedScore.value * sign, winner };
}

function squareCornerPosition(square: string, orientation: 'white' | 'black'): { left: string; top: string } | null {
  if (square.length < 2) return null;
  const fileIdx = square.charCodeAt(0) - 97;
  const rankIdx = Number(square[1]) - 1;
  if (fileIdx < 0 || fileIdx > 7 || rankIdx < 0 || rankIdx > 7) return null;
  const col = orientation === 'white' ? fileIdx : 7 - fileIdx;
  const row = orientation === 'white' ? 7 - rankIdx : rankIdx;
  return { left: `${(col + 1) * 12.5}%`, top: `${row * 12.5}%` };
}

export interface GameReviewPageProps {
  readonly input: RecapInput;
  readonly onClose: () => void;
  readonly connectionStore?: Promise<ConnectionStore>;
  readonly namespace?: ConnectionNamespace;
  readonly onAnalyze?: (fen: string) => void;
  readonly onMakeVideo?: () => void;
  readonly onOpenPuzzles?: () => void;
}

export default function GameReviewPage({
  input, onClose, connectionStore, namespace, onAnalyze, onMakeVideo, onOpenPuzzles,
}: GameReviewPageProps) {
  const [review, setReview] = useState<GameReview | null>(null);
  const [progress, setProgress] = useState<ReviewProgress | null>(null);
  const [status, setStatus] = useState<'reviewing' | 'ready' | 'stopped' | 'error'>('reviewing');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [ply, setPly] = useState(0);
  const [panelTab, setPanelTab] = useState<'summary' | 'moves' | 'agent'>('summary');
  const [orientation, setOrientation] = useState(input.orientation);
  const [practice, setPractice] = useState(false);
  const [practiceMessage, setPracticeMessage] = useState('');
  const [showLine, setShowLine] = useState(false);
  const [pgnCopied, setPgnCopied] = useState(false);
  const [savedPuzzleNotice, setSavedPuzzleNotice] = useState('');
  const [coachModels, setCoachModels] = useState<readonly CoachModelChoice[]>([]);
  const [coachChoiceId, setCoachChoiceId] = useState('');
  const [coachState, setCoachState] = useState<{ ply: number; loading: boolean; text: string; error: string } | null>(null);

  // Collaborative Agent Review MCP state
  const [agentApiOrigin, setAgentApiOrigin] = useState<string>(() => defaultReviewApiOrigin());
  const [agentFocusTopic, setAgentFocusTopic] = useState<ReviewFocusTopic>('Full game');
  const [agentInitialNote, setAgentInitialNote] = useState('');
  const [agentSession, setAgentSession] = useState<CreatedReviewSession | null>(null);
  const [agentCreating, setAgentCreating] = useState(false);
  const [agentError, setAgentError] = useState('');
  const [agentSending, setAgentSending] = useState(false);
  const [followCoach, setFollowCoach] = useState(true);
  const [showCoachDrawings, setShowCoachDrawings] = useState(true);
  const [pinnedComment, setPinnedComment] = useState<{ id: string; annotations: ReviewAnnotations | null } | null>(null);
  const [unreadCoachCount, setUnreadCoachCount] = useState(0);
  const [briefCopied, setBriefCopied] = useState(false);

  const job = useRef<AbortController | null>(null);
  const coachJob = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeMoveRef = useRef<HTMLButtonElement>(null);
  const agentSessionRef = useRef<CreatedReviewSession | null>(null);
  const followCoachRef = useRef(followCoach);
  const panelTabRef = useRef(panelTab);

  useEffect(() => { agentSessionRef.current = agentSession; }, [agentSession]);
  useEffect(() => { followCoachRef.current = followCoach; }, [followCoach]);
  useEffect(() => { panelTabRef.current = panelTab; }, [panelTab]);

  useEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController(); job.current = controller;
    void reviewGame(input.replay, controller.signal, value => { if (!controller.signal.aborted) setProgress(value); })
      .then(result => { if (!controller.signal.aborted) { setReview(result); setStatus('ready'); } })
      .catch(reason => { if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : 'Review failed. Please retry.'); setStatus('error'); } });
    return () => controller.abort();
  }, [input, attempt]);

  useEffect(() => {
    if (!connectionStore) return;
    let active = true;
    void connectionStore
      .then(store => listCoachModels(store, namespace ?? { kind: 'guest' }))
      .then(models => {
        if (!active) return;
        setCoachModels(models);
        if (models.length > 0) setCoachChoiceId(current => current || models[0]!.id);
      })
      .catch(() => { /* AI Coach remains optional when no provider is configured. */ });
    return () => { active = false; coachJob.current?.abort(); };
  }, [connectionStore, namespace]);

  // Real-time long-poll sync loop with the live Review MCP session.
  const activeSessionId = agentSession?.sessionId ?? null;
  const activeSessionOrigin = agentSession?.apiOrigin ?? '';
  const activeSessionEnded = agentSession?.state.status === 'ended';

  useEffect(() => {
    if (!activeSessionId || activeSessionEnded) return;
    const controller = new AbortController();
    let revision = agentSessionRef.current?.state.revision ?? 1;
    let seenCoachComments = (agentSessionRef.current?.state.comments ?? []).filter(c => c.author === 'coach').length;
    let lastCoachFocusRev = 0;

    const run = async () => {
      let backoffMs = 500;
      while (!controller.signal.aborted) {
        try {
          const nextState = await pollReviewSession(activeSessionOrigin, activeSessionId, revision, 12, controller.signal);
          if (controller.signal.aborted) break;
          backoffMs = 500;
          if (nextState.revision > revision) {
            revision = nextState.revision;
            const coachMessages = nextState.comments.filter(c => c.author === 'coach').length;
            if (coachMessages > seenCoachComments) {
              if (panelTabRef.current !== 'agent') {
                setUnreadCoachCount(count => count + (coachMessages - seenCoachComments));
              }
              seenCoachComments = coachMessages;
            }
            setAgentSession(current => current && current.sessionId === activeSessionId ? { ...current, state: nextState } : current);
            if (nextState.focusBy === 'coach' && followCoachRef.current && nextState.revision > lastCoachFocusRev) {
              lastCoachFocusRev = nextState.revision;
              setPly(nextState.focusPly);
              setPractice(false);
              setPracticeMessage('');
              setShowLine(false);
              setPinnedComment(null);
              setShowCoachDrawings(true);
            }
            if (nextState.status === 'ended') break;
          }
        } catch (err) {
          if (controller.signal.aborted) break;
          const message = err instanceof Error ? err.message : '';
          if (/not found|no longer active/i.test(message)) {
            setAgentError('The live review session expired or was closed.');
            break;
          }
          await new Promise<void>(resolve => {
            const timer = window.setTimeout(resolve, backoffMs);
            controller.signal.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
          });
          backoffMs = Math.min(5000, backoffMs * 2);
        }
      }
    };
    void run();
    return () => controller.abort();
  }, [activeSessionId, activeSessionOrigin, activeSessionEnded]);

  const opening = useMemo(() => formatOpening(detectOpening(input.replay.moves, input.replay.startingFen)), [input.replay]);
  const metrics = useMemo(() => review ? computeReviewMetrics(review) : null, [review]);
  const evalSeries = useMemo(() => review ? buildEvalSeries(review.moves) : [], [review]);
  const selected = ply > 0 ? review?.moves[ply - 1] : undefined;

  function openAgentTab(): void {
    setPanelTab('agent');
    setUnreadCoachCount(0);
  }

  function select(next: number, keepTab = false): void {
    const clamped = Math.max(0, Math.min(input.replay.moves.length, next));
    setPly(clamped);
    if (!keepTab && panelTab !== 'agent') {
      setPanelTab(clamped === 0 ? 'summary' : 'moves');
    }
    setPractice(false); setPracticeMessage(''); setShowLine(false);
    setPinnedComment(null);
    coachJob.current?.abort();
    const active = agentSessionRef.current;
    if (active && active.state.status !== 'ended') {
      void syncPlayerReviewFocus(active.apiOrigin, active.sessionId, active.playerToken, clamped).catch(() => undefined);
    }
  }

  function jumpToGrade(grade: MoveGrade, side?: 'white' | 'black'): void {
    if (!review) return;
    const matches = review.moves.filter(move => move.grade === grade && (!side || move.side === side));
    if (matches.length === 0) return;
    const target = matches.find(move => move.ply > ply) ?? matches[0]!;
    select(target.ply);
  }

  useEffect(() => {
    if (panelTab === 'moves' && ply > 0) {
      activeMoveRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [panelTab, ply]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); select(ply + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  });

  const displayedMove = ply > 0 ? input.replay.moves[ply - 1] : undefined;
  const answer = useMemo(() => {
    if (!selected || !showLine || practice) return null;
    const before = parsePosition(selected.fenBefore);
    const best = legalMoves(before).find(move => coordinateText(move) === selected.bestMove);
    return best ? { position: applyCoordinateMove(before, best).position, move: best } : null;
  }, [selected, showLine, practice]);

  const fen = displayedMove ? (practice ? displayedMove.fenBefore : displayedMove.fenAfter) : input.replay.startingFen;
  const position = useMemo(() => answer?.position ?? parsePosition(fen), [answer, fen]);
  const last = answer ? { from: answer.move.from, to: answer.move.to } : displayedMove && !practice ? { from: displayedMove.uci.slice(0, 2), to: displayedMove.uci.slice(2, 4) } : null;

  // Coach annotations active for the currently displayed ply (either clicked comment or live coach focus)
  const activeCoachAnnotations = useMemo<ReviewAnnotations | null>(() => {
    if (practice || !showCoachDrawings) return null;
    if (pinnedComment?.annotations && pinnedComment.annotations.ply === ply) {
      return pinnedComment.annotations;
    }
    const live = agentSession?.state.annotations ?? null;
    if (live && live.ply === ply && ((live.arrows?.length ?? 0) > 0 || (live.highlights?.length ?? 0) > 0)) {
      return live;
    }
    return null;
  }, [practice, showCoachDrawings, pinnedComment, agentSession, ply]);

  const hasHiddenCoachDrawings = useMemo(() => {
    if (practice || showCoachDrawings) return false;
    const live = agentSession?.state.annotations ?? null;
    return Boolean(
      (pinnedComment?.annotations && pinnedComment.annotations.ply === ply) ||
      (live && live.ply === ply && ((live.arrows?.length ?? 0) > 0 || (live.highlights?.length ?? 0) > 0)),
    );
  }, [practice, showCoachDrawings, pinnedComment, agentSession, ply]);

  const boardArrows = useMemo<readonly BoardAutoShape[]>(() => {
    if (practice) return [];
    const shapes: BoardAutoShape[] = [];
    if (activeCoachAnnotations) {
      shapes.push(...annotationsToAutoShapes(activeCoachAnnotations.arrows, activeCoachAnnotations.highlights));
      return shapes;
    }
    if (!selected) return shapes;
    if (selected.bestMove.length >= 4 && (showLine || ISSUES.includes(selected.grade) || selected.grade === 'tricky')) {
      shapes.push({ orig: selected.bestMove.slice(0, 2), dest: selected.bestMove.slice(2, 4), brush: 'green' });
    }
    if (!showLine && selected.uci.length >= 4 && selected.uci !== selected.bestMove && ISSUES.includes(selected.grade)) {
      shapes.push({
        orig: selected.uci.slice(0, 2),
        dest: selected.uci.slice(2, 4),
        brush: selected.grade === 'inaccuracy' ? 'yellow' : 'red',
      });
    }
    return shapes;
  }, [selected, practice, showLine, activeCoachAnnotations]);

  const boardBadge = useMemo(() => {
    if (!selected || practice || answer || selected.grade === 'unreviewed' || selected.grade === 'forced') return null;
    const pos = squareCornerPosition(selected.uci.slice(2, 4), orientation);
    if (!pos) return null;
    return {
      ...pos,
      grade: selected.grade,
      label: GRADE_LABELS[selected.grade],
    };
  }, [selected, practice, answer, orientation]);

  const currentEval = useMemo(() => {
    if (!selected) return { score: { kind: 'cp', value: 20 } as EvaluationScore, label: '+0.2', whitePercent: 52 };
    const score = evalScoreForMove(selected);
    return { score, label: formatEvaluation(score), whitePercent: whiteEvaluationPercent(score) };
  }, [selected]);

  const evaluation = selected ? selected.playedScore.kind === 'cp'
    ? formatEvaluation({ kind: 'cp', value: selected.playedScore.value * (selected.side === 'white' ? 1 : -1) })
    : `M${Math.abs(selected.playedScore.value)}` : null;

  const keyMoves = review?.moves.filter(move => KEY_MOMENTS.includes(move.grade)) ?? [];
  const nextKeyMove = keyMoves.find(move => move.ply > ply) ?? keyMoves[0];

  const coachCommentsByPly = useMemo(() => {
    const byPly = new Map<number, ReviewComment[]>();
    for (const comment of agentSession?.state.comments ?? []) {
      if (comment.author !== 'coach' || comment.ply <= 0) continue;
      const list = byPly.get(comment.ply) ?? [];
      list.push(comment);
      byPly.set(comment.ply, list);
    }
    return byPly;
  }, [agentSession]);

  const selectedCoachNote = selected ? coachCommentsByPly.get(selected.ply)?.at(-1) ?? null : null;

  const pairedMoves = useMemo(() => {
    if (!review) return [];
    const rows: { num: number; white?: ReviewedMove; black?: ReviewedMove }[] = [];
    for (const move of review.moves) {
      const moveNum = Number(move.fenBefore.split(' ')[5] ?? '1');
      let row = rows.at(-1);
      if (move.side === 'white' || !row || row.num !== moveNum) {
        row = { num: moveNum };
        rows.push(row);
      }
      if (move.side === 'white') row.white = move;
      else row.black = move;
    }
    return rows;
  }, [review]);

  async function tryMove(move: CoordinateMove): Promise<boolean> {
    if (!selected || !practice) return false;
    if (coordinateText(move) === selected.bestMove) {
      setPractice(false); setShowLine(true); setPracticeMessage(`That's Stockfish's first choice: ${selected.bestSan}.`);
    } else setPracticeMessage('That is not Stockfish’s first choice. Try another move or show the answer.');
    return false;
  }

  async function askCoach(): Promise<void> {
    if (!selected || !connectionStore) return;
    const choice = coachModels.find(item => item.id === coachChoiceId) ?? coachModels[0];
    if (!choice) return;
    coachJob.current?.abort();
    const controller = new AbortController();
    coachJob.current = controller;
    setCoachState({ ply: selected.ply, loading: true, text: '', error: '' });
    try {
      const store = await connectionStore;
      const text = await explainMoveWithAi({
        connectionStore: store,
        namespace: namespace ?? { kind: 'guest' },
        choice,
        move: selected,
        bestContinuation: continuation(selected, selected.bestLine ?? [selected.bestMove]),
        playedContinuation: selected.playedLine ? continuation(selected, selected.playedLine) : '',
        opening,
        whiteName: input.replay.players.white,
        blackName: input.replay.players.black,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setCoachState({ ply: selected.ply, loading: false, text, error: '' });
    } catch (reason) {
      if (!controller.signal.aborted) {
        setCoachState({
          ply: selected.ply,
          loading: false,
          text: '',
          error: reason instanceof Error ? reason.message : 'AI Coach request failed.',
        });
      }
    }
  }

  async function startAgentSession(): Promise<void> {
    if (!review || !metrics || agentCreating) return;
    setAgentCreating(true);
    setAgentError('');
    try {
      const payload = buildReviewPayload(review, metrics, {
        orientation,
        opening: opening ?? '',
        engineName: progress?.engine ?? 'Stockfish',
        focusTopic: agentFocusTopic,
        initialNote: agentInitialNote,
        initialPly: ply,
      });
      const created = await createReviewSession(agentApiOrigin, payload);
      setAgentSession(created);
      setFollowCoach(true);
      setShowCoachDrawings(true);
      setUnreadCoachCount(0);
    } catch (reason) {
      setAgentError(reason instanceof Error ? reason.message : 'Could not start live review session.');
    } finally {
      setAgentCreating(false);
    }
  }

  async function handleSendAgentMessage(text: string): Promise<void> {
    if (!agentSession || agentSending) return;
    setAgentSending(true);
    setAgentError('');
    try {
      const nextState = await sendPlayerReviewMessage(
        agentSession.apiOrigin,
        agentSession.sessionId,
        agentSession.playerToken,
        text,
        ply,
      );
      setAgentSession(current => current ? { ...current, state: nextState } : null);
    } catch (reason) {
      setAgentError(reason instanceof Error ? reason.message : 'Could not send message.');
    } finally {
      setAgentSending(false);
    }
  }

  function handleEndAgentSession(): void {
    const active = agentSession;
    setAgentSession(null);
    setPinnedComment(null);
    setUnreadCoachCount(0);
    setAgentError('');
    if (active) {
      void closeReviewSession(active.apiOrigin, active.sessionId, active.playerToken);
    }
  }

  function handleSelectAgentComment(comment: ReviewComment): void {
    select(comment.ply, true);
    const hasDrawings = Boolean((comment.arrows?.length ?? 0) > 0 || (comment.highlights?.length ?? 0) > 0);
    setPinnedComment({
      id: comment.id,
      annotations: hasDrawings ? {
        ply: comment.ply,
        ...(comment.arrows ? { arrows: comment.arrows } : {}),
        ...(comment.highlights ? { highlights: comment.highlights } : {}),
      } : null,
    });
    if (hasDrawings) setShowCoachDrawings(true);
  }

  function handleJumpToCoach(): void {
    if (!agentSession) return;
    setPly(agentSession.state.coachPly);
    setPractice(false);
    setPracticeMessage('');
    setShowLine(false);
    setPinnedComment(null);
    setShowCoachDrawings(true);
  }

  function copyReviewBrief(): void {
    if (!review || !metrics) return;
    const brief = buildOfflineReviewBrief(review, metrics, opening ?? '', agentFocusTopic, agentInitialNote);
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(brief).then(() => {
        setBriefCopied(true);
        window.setTimeout(() => setBriefCopied(false), 2000);
      }).catch(() => undefined);
    }
  }

  function copyPgn(): void {
    const pgn = exportReplayPgn(input.replay);
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(pgn).then(() => {
        setPgnCopied(true);
        window.setTimeout(() => setPgnCopied(false), 2000);
      }).catch(() => undefined);
    }
  }

  function saveToPuzzles(): void {
    if (!review) return;
    const count = saveBlundersFromReview(review);
    setSavedPuzzleNotice(count > 0 ? `Saved ${count} mistake${count === 1 ? '' : 's'} to Puzzles.` : 'All mistakes from this game are already in Puzzles.');
  }

  const percentage = progress?.download ?? (progress ? progress.completed / Math.max(1, progress.total) : 0);
  const activeCoach = selected && coachState?.ply === selected.ply ? coachState : null;
  const blunderCount = review?.moves.filter(m => m.grade === 'blunder' || m.grade === 'mistake' || m.grade === 'miss').length ?? 0;
  const whiteFavored = currentEval.score.kind === 'mate' ? currentEval.score.winner === 'white' : currentEval.score.value >= 0;
  const topSide: 'white' | 'black' = orientation === 'white' ? 'black' : 'white';
  const bottomSide: 'white' | 'black' = orientation;
  const topAccuracy = metrics?.[topSide].accuracy ?? null;
  const bottomAccuracy = metrics?.[bottomSide].accuracy ?? null;

  return <section className="focus-page game-review" aria-label="Game review">
    <div className="panel-heading review-heading">
      <div className="review-heading-copy">
        <h2 ref={heading} tabIndex={-1}>Game review</h2>
        <p>{input.replay.players.white} vs {input.replay.players.black}{opening ? ` · ${opening}` : ''}</p>
      </div>
      <div className="button-row review-header-actions">
        <button type="button" className="button quiet" onClick={copyPgn}>{pgnCopied ? 'PGN copied' : 'Copy PGN'}</button>
        {onAnalyze && <button type="button" className="button quiet" onClick={() => onAnalyze(fen)}>Analyze</button>}
        {onMakeVideo && <button type="button" className="button quiet" onClick={onMakeVideo}>Video</button>}
        <IconButton icon="close" label="Close review" onClick={onClose} />
      </div>
    </div>

    <div className="review-layout">
      <div className="review-board-column">
        <div className="review-player review-player-top">
          <span className="review-player-identity">
            <span className={`review-side-dot ${topSide}`} aria-hidden="true" />
            <span className="review-player-name">{input.replay.players[topSide]}</span>
          </span>
          {topAccuracy !== null && <span className="review-player-acc">{topAccuracy.toFixed(1)}%</span>}
        </div>

        <div className="review-board-stage">
          <div className={`review-eval-bar ${orientation === 'black' ? 'reversed' : ''}`} aria-label={`Evaluation ${currentEval.label}`}>
            <span className="review-eval-white" style={{ transform: `scaleY(${currentEval.whitePercent / 100})` }} />
            <span className={`review-eval-label ${whiteFavored ? 'for-white' : 'for-black'} ${whiteFavored === (orientation === 'white') ? 'at-bottom' : 'at-top'}`}>{currentEval.label}</span>
          </div>
          <div className="review-board-wrap">
            <ChessBoard orientation={orientation} model={{ position, identity: `${input.replay.gameId}/${ply}/${practice}` }} disabled={!practice} visible onMove={tryMove} view={{ position, lastMove: last }} premoveColor={null} allowPremove={false} autoShapes={boardArrows} />
            {boardBadge && (
              <span
                className="review-square-badge"
                data-grade={boardBadge.grade}
                style={{ left: boardBadge.left, top: boardBadge.top }}
                title={boardBadge.label}
                aria-hidden="true"
              >
                <VerdictGlyph grade={boardBadge.grade} size={13} />
              </span>
            )}
          </div>
        </div>

        <div className="review-player review-player-bottom">
          <span className="review-player-identity">
            <span className={`review-side-dot ${bottomSide}`} aria-hidden="true" />
            <span className="review-player-name">{input.replay.players[bottomSide]}</span>
          </span>
          {bottomAccuracy !== null && <span className="review-player-acc">{bottomAccuracy.toFixed(1)}%</span>}
        </div>

        {answer && <p className="review-board-caption">Showing the position after {selected?.bestSan}.</p>}
        {(activeCoachAnnotations || hasHiddenCoachDrawings) && (
          <div className="review-drawings-bar">
            <span>{activeCoachAnnotations ? `Coach drawings on ${selected ? selected.label : 'Start'}` : 'Coach drawings hidden'}</span>
            <button type="button" className="agent-text-btn" onClick={() => setShowCoachDrawings(value => !value)}>
              {showCoachDrawings ? 'Hide' : 'Show'}
            </button>
          </div>
        )}

        <div className="review-navigation" aria-label="Move navigation">
          <div className="review-nav-transport">
            <IconButton icon="first" label="First position" disabled={ply === 0} onClick={() => select(0)} />
            <IconButton icon="back" label="Previous move" disabled={ply === 0} onClick={() => select(ply - 1)} />
            <span className="review-ply-counter">{ply} / {input.replay.moves.length}</span>
            <IconButton icon="next" label="Next move" disabled={ply === input.replay.moves.length} onClick={() => select(ply + 1)} />
            <IconButton icon="last" label="Last move" disabled={ply === input.replay.moves.length} onClick={() => select(input.replay.moves.length)} />
          </div>
          <IconButton icon="flip" label="Flip board" onClick={() => setOrientation(side => side === 'white' ? 'black' : 'white')} />
        </div>

        {review && evalSeries.length > 0 && <EvaluationChart points={evalSeries} selectedPly={ply} onSelect={select} />}
      </div>

      <div className="review-panel">
        {status === 'reviewing' && (
          <div className="review-inspector review-state" role="status">
            <h3>Analyzing the game</h3>
            <p>{progress?.download != null ? 'Downloading Stockfish for this browser.' : 'Stockfish is checking each move. You can leave and continue later.'}</p>
            <progress value={percentage} max={1} aria-label="Review progress" />
            <p>{progress?.engine ?? 'Stockfish'} · {progress?.completed ?? 0} of {input.replay.moves.length} moves</p>
            <button className="button secondary" type="button" onClick={() => { job.current?.abort(); setStatus('stopped'); }}>Pause review</button>
          </div>
        )}

        {(status === 'stopped' || status === 'error') && (
          <div className="review-inspector review-state">
            <h3>{status === 'stopped' ? 'Review paused' : 'Review unavailable'}</h3>
            <p role={status === 'error' ? 'alert' : undefined}>{status === 'error' ? error : 'Your completed analysis is saved on this device.'}</p>
            <button className="button primary" type="button" onClick={() => { setError(''); setStatus('reviewing'); setAttempt(value => value + 1); }}>Continue review</button>
          </div>
        )}

        {review && metrics && (
          <div className="review-inspector">
            <div className="review-tabs" role="tablist" aria-label="Review views">
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'summary'}
                className="review-tab"
                onClick={() => setPanelTab('summary')}
              >
                Summary
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'moves'}
                className="review-tab"
                onClick={() => setPanelTab('moves')}
              >
                Moves ({review.moves.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panelTab === 'agent'}
                className="review-tab"
                onClick={openAgentTab}
              >
                {agentSession && (
                  <span className={`agent-dot ${agentSession.state.coachConnected ? 'live' : 'waiting'}`} aria-hidden="true" />
                )}
                <span>Agent</span>
                {unreadCoachCount > 0 && <span className="review-tab-count" aria-label={`${unreadCoachCount} unread`}>{unreadCoachCount}</span>}
              </button>
            </div>

            {panelTab === 'summary' && (
              <div className="review-summary">
                <div className="review-summary-head">
                  <h3>Game summary</h3>
                  <span className="review-meta-text">{progress?.engine ?? 'Stockfish'}</span>
                </div>

                <div className="report-players-strip">
                  <div className="report-player-col">
                    <span className="report-player-label">
                      <span className="review-side-dot white" aria-hidden="true" />
                      <span className="report-player-name">{input.replay.players.white}</span>
                    </span>
                    <strong className="report-accuracy">{metrics.white.accuracy !== null ? `${metrics.white.accuracy.toFixed(1)}%` : '—'}</strong>
                    <span className="report-sub">Est. {metrics.white.gameRating ?? '—'}</span>
                  </div>
                  <div className="report-player-col">
                    <span className="report-player-label">
                      <span className="review-side-dot black" aria-hidden="true" />
                      <span className="report-player-name">{input.replay.players.black}</span>
                    </span>
                    <strong className="report-accuracy">{metrics.black.accuracy !== null ? `${metrics.black.accuracy.toFixed(1)}%` : '—'}</strong>
                    <span className="report-sub">Est. {metrics.black.gameRating ?? '—'}</span>
                  </div>
                </div>

                <div className="report-table" role="table" aria-label="Move classifications">
                  {REPORT_CARD_GRADES.map(grade => {
                    const w = metrics.white.counts[grade];
                    const b = metrics.black.counts[grade];
                    if (w === 0 && b === 0 && !CORE_REPORT_GRADES.has(grade)) return null;
                    const total = w + b;
                    return (
                      <div key={grade} className="report-row" role="row">
                        <span className="report-cell-side" role="cell">
                          {w > 0 ? (
                            <button
                              type="button"
                              className="report-count-btn"
                              data-grade={grade}
                              onClick={() => jumpToGrade(grade, 'white')}
                              title={`Jump to White's ${GRADE_LABELS[grade]}`}
                            >
                              {w}
                            </button>
                          ) : (
                            <span className="report-count-zero">0</span>
                          )}
                        </span>
                        <span className="report-cell-label" role="cell">
                          {total > 0 ? (
                            <button
                              type="button"
                              className="report-label-btn"
                              onClick={() => jumpToGrade(grade)}
                              title={`Jump to ${GRADE_LABELS[grade]}`}
                            >
                              <VerdictBadge grade={grade} size="sm" />
                              <span>{GRADE_LABELS[grade]}</span>
                            </button>
                          ) : (
                            <span className="report-label-static">
                              <VerdictBadge grade={grade} size="sm" />
                              <span>{GRADE_LABELS[grade]}</span>
                            </span>
                          )}
                        </span>
                        <span className="report-cell-side" role="cell">
                          {b > 0 ? (
                            <button
                              type="button"
                              className="report-count-btn"
                              data-grade={grade}
                              onClick={() => jumpToGrade(grade, 'black')}
                              title={`Jump to Black's ${GRADE_LABELS[grade]}`}
                            >
                              {b}
                            </button>
                          ) : (
                            <span className="report-count-zero">0</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="report-phases" aria-label="Game phases">
                  {PHASES.map(phase => {
                    const wp = metrics.white.phases[phase.id];
                    const bp = metrics.black.phases[phase.id];
                    if (wp.moves === 0 && bp.moves === 0) return null;
                    return (
                      <div key={phase.id} className="report-phase-row">
                        <span className="phase-stat" data-grade={wp.verdict ?? undefined}>
                          {wp.verdict ? <><VerdictGlyph grade={wp.verdict} size={11} /><span>{wp.accuracy?.toFixed(0) ?? ''}%</span></> : '—'}
                        </span>
                        <span className="phase-name">{phase.label}</span>
                        <span className="phase-stat" data-grade={bp.verdict ?? undefined}>
                          {bp.verdict ? <><VerdictGlyph grade={bp.verdict} size={11} /><span>{bp.accuracy?.toFixed(0) ?? ''}%</span></> : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="review-summary-foot">
                  <div className="review-summary-actions">
                    {nextKeyMove && (
                      <button type="button" className="button primary" onClick={() => select(nextKeyMove.ply)}>
                        {ply === 0 ? 'Start reviewing' : 'Next key moment'}
                      </button>
                    )}
                    {blunderCount > 0 && (
                      <button type="button" className="agent-text-btn" onClick={saveToPuzzles}>
                        Save mistakes to puzzles
                      </button>
                    )}
                    {onOpenPuzzles && savedPuzzleNotice && (
                      <button type="button" className="agent-text-btn is-on" onClick={onOpenPuzzles}>Open puzzles</button>
                    )}
                  </div>
                  {!nextKeyMove && <p className="review-depth">Clean game — no inaccuracies, misses, mistakes, or blunders found.</p>}
                  {savedPuzzleNotice && <p className="review-status-note" role="status">{savedPuzzleNotice}</p>}
                </div>
              </div>
            )}

            {panelTab === 'moves' && (
              <div className="review-moves-view">
                {selected ? (
                  <div className="review-coach-section" data-grade={selected.grade} aria-live="polite">
                    <div className="review-coach-head">
                      <div className="review-coach-title">
                        <h3>{selected.label}</h3>
                        <VerdictBadge grade={selected.grade} size="sm" withLabel />
                      </div>
                      <span className="review-meta-text">{evaluation} · d{selected.depth}</span>
                    </div>

                    <p className="review-explanation">{selected.explanation}</p>

                    {selectedCoachNote && (
                      <div className="review-agent-note-preview">
                        <div className="review-agent-note-head">
                          <span>{selectedCoachNote.authorName}</span>
                          <button type="button" className="agent-text-btn" onClick={openAgentTab}>Reply in Agent</button>
                        </div>
                        <p>{selectedCoachNote.text}</p>
                      </div>
                    )}

                    {(ISSUES.includes(selected.grade) || selected.grade === 'tricky') && selected.bestSan && (
                      <div className="review-best-callout">
                        <p className="review-advice">Best move: <strong>{selected.bestSan}</strong></p>
                        <div className="review-actions">
                          <button className="button secondary review-compact-btn" type="button" onClick={() => { setPractice(true); setShowLine(false); setPracticeMessage('Find the move Stockfish prefers.'); }}>Try again</button>
                          <button className="agent-text-btn" type="button" onClick={() => { setPractice(false); setShowLine(value => !value); setPracticeMessage(''); }}>{showLine ? 'Hide line' : 'Show best line'}</button>
                          {nextKeyMove && nextKeyMove.ply !== ply && (
                            <button className="agent-text-btn" type="button" onClick={() => select(nextKeyMove.ply)}>Next key moment</button>
                          )}
                        </div>
                      </div>
                    )}

                    {!(ISSUES.includes(selected.grade) || selected.grade === 'tricky') && nextKeyMove && nextKeyMove.ply !== ply && (
                      <div className="review-actions">
                        <button className="button secondary review-compact-btn" type="button" onClick={() => select(nextKeyMove.ply)}>Next key moment</button>
                      </div>
                    )}

                    {practiceMessage && <p className="review-well-note" role="status">{practiceMessage}</p>}
                    {showLine && <p className="review-well-note"><strong>Possible continuation</strong><br /><span className="agent-mono">{continuation(selected, selected.bestLine ?? [selected.bestMove])}</span></p>}
                    {showLine && selected.playedLine && (ISSUES.includes(selected.grade) || selected.grade === 'tricky') && (
                      <p className="review-well-note"><strong>After the move played</strong><br /><span className="agent-mono">{continuation(selected, selected.playedLine)}</span></p>
                    )}

                    {coachModels.length > 0 && (
                      <div className="review-coach">
                        <div className="review-coach-controls">
                          {coachModels.length > 1 && (
                            <select aria-label="AI coach model" value={coachChoiceId} onChange={event => setCoachChoiceId(event.target.value)}>
                              {coachModels.map(model => <option key={model.id} value={model.id}>{model.displayName}</option>)}
                            </select>
                          )}
                          <button className="button secondary review-compact-btn" type="button" disabled={activeCoach?.loading} onClick={() => void askCoach()}>
                            <span>{activeCoach?.loading ? 'Asking coach…' : 'Explain with AI'}</span>
                          </button>
                        </div>
                        {activeCoach?.text && <div className="review-well-note review-coach-answer">{activeCoach.text}</div>}
                        {activeCoach?.error && <p className="review-well-note" role="alert">{activeCoach.error}</p>}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="review-coach-section review-coach-empty">
                    <p>Select a move below to inspect Stockfish’s verdict.</p>
                    {nextKeyMove && (
                      <button type="button" className="button primary review-compact-btn" onClick={() => select(nextKeyMove.ply)}>Start reviewing</button>
                    )}
                  </div>
                )}

                <div className="review-moves-section">
                  <div className="review-moves-head">
                    <h3>Move list</h3>
                    <span className="review-meta-text">{review.moves.length} plies</span>
                  </div>
                  <div className="review-move-grid">
                    {pairedMoves.map(row => (
                      <div key={row.num} className="review-move-pair">
                        <span className="review-move-num">{row.num}.</span>
                        {(['white', 'black'] as const).map(side => {
                          const move = row[side];
                          if (!move) return <span key={side} />;
                          const isCurrent = ply === move.ply;
                          const hasAgentNote = coachCommentsByPly.has(move.ply);
                          return (
                            <button
                              key={move.ply}
                              ref={isCurrent ? activeMoveRef : undefined}
                              type="button"
                              className="review-move-cell"
                              data-grade={move.grade}
                              aria-current={isCurrent ? 'step' : undefined}
                              onClick={() => select(move.ply)}
                            >
                              <span className="review-move-san">{move.san}</span>
                              <span className="review-move-marks">
                                {hasAgentNote && <span className="review-move-note-dot" title="Agent coach commented" aria-hidden="true" />}
                                <VerdictBadge grade={move.grade} size="sm" />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {panelTab === 'agent' && (
              <AgentReviewPanel
                moves={review.moves}
                currentPly={ply}
                session={agentSession}
                creating={agentCreating}
                error={agentError}
                apiOrigin={agentApiOrigin}
                onApiOriginChange={setAgentApiOrigin}
                focusTopic={agentFocusTopic}
                onFocusTopicChange={setAgentFocusTopic}
                initialNote={agentInitialNote}
                onInitialNoteChange={setAgentInitialNote}
                followCoach={followCoach}
                onFollowCoachChange={setFollowCoach}
                activeCommentId={pinnedComment?.id ?? null}
                showingCoachDrawings={showCoachDrawings}
                sendingMessage={agentSending}
                briefCopied={briefCopied}
                onStartSession={() => void startAgentSession()}
                onCopyBrief={copyReviewBrief}
                onSendMessage={text => void handleSendAgentMessage(text)}
                onEndSession={handleEndAgentSession}
                onSelectComment={handleSelectAgentComment}
                onJumpToCoach={handleJumpToCoach}
              />
            )}
          </div>
        )}
      </div>
    </div>
  </section>;
}
