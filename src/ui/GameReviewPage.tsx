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
import { detectOpening, formatOpening } from '../openings/index.js';
import { exportReplayPgn } from '../pgn/index.js';
import { saveBlundersFromReview } from '../puzzles/store.js';
import type { ConnectionNamespace, ConnectionStore } from '../providers/connections/index.js';
import { ChessBoard } from './ChessBoard.js';
import type { BoardAutoShape } from './ChessBoard.js';
import { EvaluationChart } from './EvaluationChart.js';
import { Icon, IconButton } from './Icon.js';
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
  const [panelTab, setPanelTab] = useState<'summary' | 'moves'>('summary');
  const [orientation, setOrientation] = useState(input.orientation);
  const [practice, setPractice] = useState(false);
  const [practiceMessage, setPracticeMessage] = useState('');
  const [showLine, setShowLine] = useState(false);
  const [pgnCopied, setPgnCopied] = useState(false);
  const [savedPuzzleNotice, setSavedPuzzleNotice] = useState('');
  const [coachModels, setCoachModels] = useState<readonly CoachModelChoice[]>([]);
  const [coachChoiceId, setCoachChoiceId] = useState('');
  const [coachState, setCoachState] = useState<{ ply: number; loading: boolean; text: string; error: string } | null>(null);
  const job = useRef<AbortController | null>(null);
  const coachJob = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeMoveRef = useRef<HTMLButtonElement>(null);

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

  const opening = useMemo(() => formatOpening(detectOpening(input.replay.moves, input.replay.startingFen)), [input.replay]);
  const metrics = useMemo(() => review ? computeReviewMetrics(review) : null, [review]);
  const evalSeries = useMemo(() => review ? buildEvalSeries(review.moves) : [], [review]);
  const selected = ply > 0 ? review?.moves[ply - 1] : undefined;

  function select(next: number): void {
    const clamped = Math.max(0, Math.min(input.replay.moves.length, next));
    setPly(clamped);
    setPanelTab(clamped === 0 ? 'summary' : 'moves');
    setPractice(false); setPracticeMessage(''); setShowLine(false);
    coachJob.current?.abort();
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

  const boardArrows = useMemo<readonly BoardAutoShape[]>(() => {
    if (!selected || practice) return [];
    const shapes: BoardAutoShape[] = [];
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
  }, [selected, practice, showLine]);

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
            {bottomAccuracy !== null && <span className="review-player-acc">{bottomAccuracy.toFixed(1)}%</span>}
          </span>
          <IconButton icon="flip" label="Flip board" onClick={() => setOrientation(side => side === 'white' ? 'black' : 'white')} />
        </div>

        {answer && <p className="review-board-caption">Showing the position after {selected?.bestSan}.</p>}

        <div className="review-navigation" aria-label="Move navigation">
          <IconButton icon="first" label="First position" disabled={ply === 0} onClick={() => select(0)} />
          <IconButton icon="back" label="Previous move" disabled={ply === 0} onClick={() => select(ply - 1)} />
          <span className="review-ply-counter">{ply} / {input.replay.moves.length}</span>
          <IconButton icon="next" label="Next move" disabled={ply === input.replay.moves.length} onClick={() => select(ply + 1)} />
          <IconButton icon="last" label="Last move" disabled={ply === input.replay.moves.length} onClick={() => select(input.replay.moves.length)} />
        </div>

        {review && evalSeries.length > 0 && <EvaluationChart points={evalSeries} selectedPly={ply} onSelect={select} />}
      </div>

      <div className="review-panel">
        {status === 'reviewing' && (
          <div className="review-card review-state" role="status">
            <h3>Analyzing the game</h3>
            <p>{progress?.download != null ? 'Downloading Stockfish for this browser.' : 'Stockfish is checking each move. You can leave and continue later.'}</p>
            <progress value={percentage} max={1} aria-label="Review progress" />
            <p>{progress?.engine ?? 'Stockfish'} · {progress?.completed ?? 0} of {input.replay.moves.length} moves</p>
            <button className="button secondary" type="button" onClick={() => { job.current?.abort(); setStatus('stopped'); }}>Pause review</button>
          </div>
        )}

        {(status === 'stopped' || status === 'error') && (
          <div className="review-card review-state">
            <h3>{status === 'stopped' ? 'Review paused' : 'Review unavailable'}</h3>
            <p role={status === 'error' ? 'alert' : undefined}>{status === 'error' ? error : 'Your completed analysis is saved on this device.'}</p>
            <button className="button primary" type="button" onClick={() => { setError(''); setStatus('reviewing'); setAttempt(value => value + 1); }}>Continue review</button>
          </div>
        )}

        {review && metrics && <>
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
          </div>

          {panelTab === 'summary' ? (
            <div className="review-card review-summary">
              <div className="review-summary-head">
                <h3>Game summary</h3>
                <span className="review-meta-chip">{progress?.engine ?? 'Stockfish'}</span>
              </div>

              <div className="report-players-row">
                <div className="report-player-card white">
                  <span className="report-player-name">{input.replay.players.white}</span>
                  <strong className="report-accuracy">{metrics.white.accuracy !== null ? metrics.white.accuracy.toFixed(1) : '—'}</strong>
                  <span className="report-sub">Accuracy</span>
                </div>
                <div className="report-player-card black">
                  <span className="report-player-name">{input.replay.players.black}</span>
                  <strong className="report-accuracy">{metrics.black.accuracy !== null ? metrics.black.accuracy.toFixed(1) : '—'}</strong>
                  <span className="report-sub">Accuracy</span>
                </div>
              </div>

              <div className="report-rating-row">
                <strong className="report-rating-pill">{metrics.white.gameRating ?? '—'}</strong>
                <span className="report-rating-label">Game Rating</span>
                <strong className="report-rating-pill">{metrics.black.gameRating ?? '—'}</strong>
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
                      <span className="phase-badge" data-grade={wp.verdict ?? undefined}>
                        {wp.verdict ? <><VerdictGlyph grade={wp.verdict} size={10} /><span>{wp.accuracy?.toFixed(0) ?? ''}%</span></> : '—'}
                      </span>
                      <span className="phase-name">{phase.label}</span>
                      <span className="phase-badge" data-grade={bp.verdict ?? undefined}>
                        {bp.verdict ? <><VerdictGlyph grade={bp.verdict} size={10} /><span>{bp.accuracy?.toFixed(0) ?? ''}%</span></> : '—'}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="review-actions review-summary-actions">
                {nextKeyMove && (
                  <button type="button" className="button primary" onClick={() => select(nextKeyMove.ply)}>
                    {ply === 0 ? 'Start reviewing' : 'Next key moment'}
                  </button>
                )}
                {blunderCount > 0 && (
                  <button type="button" className="button secondary" onClick={saveToPuzzles}>
                    Save mistakes to puzzles
                  </button>
                )}
                {onOpenPuzzles && savedPuzzleNotice && (
                  <button type="button" className="button quiet" onClick={onOpenPuzzles}>Open puzzles</button>
                )}
              </div>
              {!nextKeyMove && <p className="review-depth">Clean game — no inaccuracies, misses, mistakes, or blunders found.</p>}
              {savedPuzzleNotice && <p className="review-practice-message" role="status">{savedPuzzleNotice}</p>}
            </div>
          ) : (
            <div className="review-moves-stack">
              {selected ? (
                <div className="review-card review-coach-card" data-grade={selected.grade} aria-live="polite">
                  <div className="review-coach-head">
                    <div className="review-coach-title">
                      <h3>{selected.label}</h3>
                      <VerdictBadge grade={selected.grade} size="md" withLabel />
                    </div>
                    <span className="review-meta-chip">{evaluation} · d{selected.depth}</span>
                  </div>

                  <p className="review-explanation">{selected.explanation}</p>

                  {(ISSUES.includes(selected.grade) || selected.grade === 'tricky') && selected.bestSan && (
                    <div className="review-best-callout">
                      <p className="review-advice">Best was <strong>{selected.bestSan}</strong>. Try finding it yourself or preview the line.</p>
                      <div className="review-actions">
                        <button className="button secondary" type="button" onClick={() => { setPractice(true); setShowLine(false); setPracticeMessage('Find the move Stockfish prefers.'); }}>Try again</button>
                        <button className="button quiet" type="button" onClick={() => { setPractice(false); setShowLine(value => !value); setPracticeMessage(''); }}>{showLine ? 'Hide line' : 'Show best line'}</button>
                        {nextKeyMove && nextKeyMove.ply !== ply && (
                          <button className="button quiet" type="button" onClick={() => select(nextKeyMove.ply)}>Next key moment</button>
                        )}
                      </div>
                    </div>
                  )}

                  {!(ISSUES.includes(selected.grade) || selected.grade === 'tricky') && nextKeyMove && nextKeyMove.ply !== ply && (
                    <div className="review-actions">
                      <button className="button secondary" type="button" onClick={() => select(nextKeyMove.ply)}>Next key moment</button>
                    </div>
                  )}

                  {practiceMessage && <p className="review-practice-message" role="status">{practiceMessage}</p>}
                  {showLine && <p className="review-line"><strong>Possible continuation</strong><br />{continuation(selected, selected.bestLine ?? [selected.bestMove])}</p>}
                  {showLine && selected.playedLine && (ISSUES.includes(selected.grade) || selected.grade === 'tricky') && (
                    <p className="review-line"><strong>After the move played</strong><br />{continuation(selected, selected.playedLine)}</p>
                  )}

                  {coachModels.length > 0 && (
                    <div className="review-coach">
                      <div className="review-coach-controls">
                        {coachModels.length > 1 && (
                          <select aria-label="AI coach model" value={coachChoiceId} onChange={event => setCoachChoiceId(event.target.value)}>
                            {coachModels.map(model => <option key={model.id} value={model.id}>{model.displayName}</option>)}
                          </select>
                        )}
                        <button className="button secondary" type="button" disabled={activeCoach?.loading} onClick={() => void askCoach()}>
                          <Icon name="bot" />
                          <span>{activeCoach?.loading ? 'Asking coach…' : 'Explain with AI'}</span>
                        </button>
                      </div>
                      {activeCoach?.text && <div className="review-coach-answer">{activeCoach.text}</div>}
                      {activeCoach?.error && <p className="review-practice-message" role="alert">{activeCoach.error}</p>}
                    </div>
                  )}
                </div>
              ) : (
                <div className="review-card review-coach-empty">
                  <p>Pick any move below to inspect Stockfish’s verdict.</p>
                  {nextKeyMove && (
                    <button type="button" className="button primary" onClick={() => select(nextKeyMove.ply)}>Start reviewing</button>
                  )}
                </div>
              )}

              <div className="review-card review-moves">
                <div className="review-moves-head">
                  <h3>Move list</h3>
                  <span className="review-depth">{review.moves.length} plies</span>
                </div>
                <div className="review-move-grid">
                  {pairedMoves.map(row => (
                    <div key={row.num} className="review-move-pair">
                      <span className="review-move-num">{row.num}.</span>
                      {(['white', 'black'] as const).map(side => {
                        const move = row[side];
                        if (!move) return <span key={side} />;
                        const isCurrent = ply === move.ply;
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
                            <VerdictBadge grade={move.grade} size="sm" />
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>}
      </div>
    </div>
  </section>;
}
