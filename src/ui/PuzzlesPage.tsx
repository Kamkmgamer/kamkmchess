import { useMemo, useState } from 'react';
import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import type { CoordinateMove } from '../rules/index.js';
import { coordinateText } from '../review/replay.js';
import { deletePuzzle, listPuzzles, recordPuzzleResult } from '../puzzles/store.js';
import type { ChessPuzzle } from '../puzzles/store.js';
import { ChessBoard } from './ChessBoard.js';
import type { BoardAutoShape } from './ChessBoard.js';
import { IconButton } from './Icon.js';
import './studio-pages.css';

export interface PuzzlesPageProps {
  readonly onClose: () => void;
  readonly onAnalyzeFen?: (fen: string) => void;
}

export default function PuzzlesPage({ onClose, onAnalyzeFen }: PuzzlesPageProps) {
  const [puzzles, setPuzzles] = useState<readonly ChessPuzzle[]>(() => listPuzzles());
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState(0);
  const [currentFen, setCurrentFen] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [status, setStatus] = useState<{ tone: 'idle' | 'solved' | 'wrong'; text: string }>({ tone: 'idle', text: '' });
  const [hint, setHint] = useState(false);
  const [streak, setStreak] = useState(0);

  const active = puzzles[index] ?? puzzles[0] ?? null;
  const displayedFen = currentFen ?? active?.fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const position = useMemo(() => parsePosition(displayedFen), [displayedFen]);
  const setupArrow = active?.setupMove && step === 0
    ? { from: active.setupMove.slice(0, 2), to: active.setupMove.slice(2, 4) }
    : null;

  const selectPuzzle = (nextIndex: number) => {
    setIndex(nextIndex);
    setStep(0);
    setCurrentFen(null);
    setLastMove(null);
    setStatus({ tone: 'idle', text: '' });
    setHint(false);
  };

  const expectedUci = active?.solution[step] ?? '';

  const autoShapes = useMemo<readonly BoardAutoShape[]>(() => {
    if (!active || status.tone === 'solved' || !hint || expectedUci.length < 4) return [];
    return [{ orig: expectedUci.slice(0, 2), brush: 'blue' }];
  }, [active, status.tone, hint, expectedUci]);

  const onMove = async (move: CoordinateMove): Promise<boolean> => {
    if (!active || status.tone === 'solved') return false;
    const uci = coordinateText(move);
    const expected = active.solution[step];
    if (!expected) return false;
    const match = uci === expected || (expected.length === 5 && uci === expected.slice(0, 4) && move.promotion === undefined);
    if (!match) {
      recordPuzzleResult(active.id, false);
      setStreak(0);
      setStatus({ tone: 'wrong', text: 'Not quite — try another move or use Hint.' });
      return false;
    }

    const exact = legalMoves(position).find(c => coordinateText(c) === expected);
    if (!exact) return false;
    let nextPos = applyCoordinateMove(position, exact).position;
    let nextStep = step + 1;
    let nextLast: { from: string; to: string } = { from: exact.from, to: exact.to };

    // Auto-play the opponent's reply if the puzzle has a follow-up move.
    if (nextStep < active.solution.length) {
      const replyUci = active.solution[nextStep]!;
      const reply = legalMoves(nextPos).find(c => coordinateText(c) === replyUci);
      if (reply) {
        nextPos = applyCoordinateMove(nextPos, reply).position;
        nextLast = { from: reply.from, to: reply.to };
        nextStep += 1;
      }
    }

    setCurrentFen(nextPos.fen);
    setLastMove(nextLast);
    setHint(false);

    if (nextStep >= active.solution.length) {
      recordPuzzleResult(active.id, true);
      setPuzzles(listPuzzles());
      setStreak(s => s + 1);
      setStatus({ tone: 'solved', text: `Solved! Best move: ${active.solutionSan}.` });
    } else {
      setStep(nextStep);
      setStatus({ tone: 'idle', text: 'Good move! Keep going.' });
    }
    return true;
  };

  const showSolution = () => {
    if (!active) return;
    const expected = active.solution[step];
    if (!expected) return;
    const exact = legalMoves(position).find(c => coordinateText(c) === expected);
    if (exact) {
      const next = applyCoordinateMove(position, exact);
      setCurrentFen(next.position.fen);
      setLastMove({ from: exact.from, to: exact.to });
    }
    recordPuzzleResult(active.id, false);
    setStreak(0);
    setStatus({ tone: 'solved', text: `Solution: ${active.solutionSan}` });
  };

  const removeCustom = () => {
    if (!active || active.source !== 'blunder') return;
    deletePuzzle(active.id);
    const updated = listPuzzles();
    setPuzzles(updated);
    selectPuzzle(Math.min(index, Math.max(0, updated.length - 1)));
  };

  const blunderCount = puzzles.filter(p => p.source === 'blunder').length;

  return (
    <section className="focus-page studio-page" aria-label="Puzzles trainer">
      <div className="panel-heading studio-heading">
        <div className="studio-heading-copy">
          <h2>Puzzles</h2>
          <p>{blunderCount > 0 ? `${blunderCount} saved blunder${blunderCount === 1 ? '' : 's'} · ` : ''}Streak {streak}</p>
        </div>
        <IconButton icon="close" label="Close puzzles" onClick={onClose} />
      </div>

      {active && (
        <div className="studio-board-layout">
          <div className="studio-board-column">
            <ChessBoard
              orientation={active.sideToMove}
              model={{ position, identity: `puzzle/${active.id}/${step}` }}
              disabled={status.tone === 'solved'}
              visible
              onMove={onMove}
              view={{ position, lastMove: lastMove ?? setupArrow }}
              premoveColor={null}
              allowPremove={false}
              autoShapes={autoShapes}
            />
          </div>

          <aside className="studio-inspector" aria-label="Puzzle details">
            <div className="studio-section">
              <div className="studio-section-head">
                <h3>{active.title}</h3>
                <span className="puzzle-turn-label">
                  <span className={`puzzle-side-dot ${active.sideToMove}`} aria-hidden="true" />
                  {active.sideToMove === 'white' ? 'White to move' : 'Black to move'}
                </span>
              </div>
              {active.sourceGame && <p className="studio-muted">From {active.sourceGame}</p>}
              <p className="puzzle-status" data-tone={status.tone} role="status">
                {status.text || `Find the best move for ${active.sideToMove === 'white' ? 'White' : 'Black'}.`}
              </p>
              <div className="studio-actions">
                <button type="button" className="button primary" onClick={() => selectPuzzle((index + 1) % puzzles.length)}>Next puzzle</button>
                {status.tone !== 'solved' && <button type="button" className="button secondary" onClick={() => setHint(true)}>Hint</button>}
                {status.tone !== 'solved' && <button type="button" className="button quiet" onClick={showSolution}>Show solution</button>}
                {onAnalyzeFen && <button type="button" className="button quiet" onClick={() => onAnalyzeFen(active.fen)}>Analyze</button>}
                {active.source === 'blunder' && <button type="button" className="button quiet" onClick={removeCustom}>Remove</button>}
              </div>
            </div>

            <div className="studio-section studio-section-flush">
              <div className="studio-section-head">
                <h3>Queue ({puzzles.length})</h3>
              </div>
              <div className="puzzle-queue">
                {puzzles.map((item, i) => (
                  <button key={item.id} type="button" className="puzzle-queue-item" aria-current={i === index ? 'true' : undefined} onClick={() => selectPuzzle(i)}>
                    <span className="puzzle-queue-title">
                      <span>{item.title}</span>
                      {item.source === 'blunder' && <span className="puzzle-queue-kind">Blunder</span>}
                    </span>
                    <span className="puzzle-queue-meta">{item.solvedCount > 0 ? `Solved ×${item.solvedCount}` : 'Due'}</span>
                  </button>
                ))}
              </div>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
