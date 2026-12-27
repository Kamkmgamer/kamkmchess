import { useEffect, useMemo, useRef, useState } from 'react';
import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import type { CoordinateMove, Promotion } from '../rules/index.js';
import { coordinateText } from '../review/replay.js';
import { MultiPvEvaluator } from '../engines/multi-pv.js';
import type { MultiPvSnapshot } from '../engines/multi-pv.js';
import { detectOpening, formatOpening } from '../openings/index.js';
import { exportPgn } from '../pgn/index.js';
import { ChessBoard } from './ChessBoard.js';
import type { BoardAutoShape } from './ChessBoard.js';
import { EvaluationBar } from './EvaluationBar.js';
import { IconButton } from './Icon.js';
import { PROMOTIONS } from './promotion-options.js';
import { pieceImage } from './piece-image.js';
import { usePieceStyle } from './use-piece-style.js';
import './studio-pages.css';

export interface AnalysisMove {
  readonly uci: string;
  readonly san: string;
  readonly fenAfter: string;
  readonly from: string;
  readonly to: string;
}

export interface AnalysisPageProps {
  readonly startingFen: string;
  readonly initialMoves?: readonly AnalysisMove[];
  readonly orientation: 'white' | 'black';
  readonly whiteLabel?: string;
  readonly blackLabel?: string;
  readonly onClose: () => void;
  readonly onPlayFromHere: (fen: string) => void;
}

export default function AnalysisPage({
  startingFen, initialMoves = [], orientation: initialOrientation,
  whiteLabel = 'White', blackLabel = 'Black', onClose, onPlayFromHere,
}: AnalysisPageProps) {
  const [moves, setMoves] = useState<readonly AnalysisMove[]>(initialMoves);
  const [ply, setPly] = useState(initialMoves.length);
  const [orientation, setOrientation] = useState<'white' | 'black'>(initialOrientation);
  const [engineOn, setEngineOn] = useState(true);
  const [multiPvCount, setMultiPvCount] = useState(3);
  const [result, setResult] = useState<{ fen: string; count: number; snapshot: MultiPvSnapshot } | null>(null);
  const [engineStatus, setEngineStatus] = useState('Starting Stockfish…');
  const [promotion, setPromotion] = useState<Omit<CoordinateMove, 'promotion'> | null>(null);
  const [copied, setCopied] = useState<'fen' | 'pgn' | null>(null);
  const pieceStyle = usePieceStyle();
  const evaluatorRef = useRef<MultiPvEvaluator | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { headingRef.current?.focus(); }, []);

  useEffect(() => {
    const evaluator = new MultiPvEvaluator();
    evaluatorRef.current = evaluator;
    return () => { evaluator.close(); evaluatorRef.current = null; };
  }, []);

  const activeMoves = useMemo(() => moves.slice(0, ply), [moves, ply]);
  const currentFen = activeMoves.at(-1)?.fenAfter ?? startingFen;
  const analysis = result?.fen === currentFen && result.count === multiPvCount ? result.snapshot : null;
  const position = useMemo(() => parsePosition(currentFen), [currentFen]);
  const lastMove = activeMoves.at(-1) ? { from: activeMoves.at(-1)!.from, to: activeMoves.at(-1)!.to } : null;
  const opening = useMemo(() => formatOpening(detectOpening(activeMoves, startingFen)), [activeMoves, startingFen]);

  useEffect(() => {
    if (!engineOn) {
      evaluatorRef.current?.close();
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setEngineStatus('Analyzing…');
      void evaluatorRef.current?.analyze(
        currentFen,
        { multiPv: multiPvCount, moveTimeMs: 3_000 },
        controller.signal,
        snapshot => {
          if (!controller.signal.aborted) {
            setResult({ fen: currentFen, count: multiPvCount, snapshot });
            setEngineStatus(snapshot.lines.length === 0 ? 'No legal moves.' : `${snapshot.engineName} · depth ${snapshot.depth}`);
          }
        },
        (name, progress) => {
          if (controller.signal.aborted) return;
          if (progress?.phase === 'downloading') {
            setEngineStatus(`Downloading ${name} (${Math.min(100, Math.round((progress.loaded / Math.max(1, progress.total)) * 100))}%)`);
          } else {
            setEngineStatus(`Preparing ${name}…`);
          }
        },
      ).catch(reason => {
        if (!controller.signal.aborted) {
          setEngineStatus(reason instanceof Error ? reason.message : 'Engine unavailable.');
        }
      });
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [currentFen, engineOn, multiPvCount]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); setPly(v => Math.max(0, v - 1)); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); setPly(v => Math.min(moves.length, v + 1)); }
      else if (event.key === 'Home') { event.preventDefault(); setPly(0); }
      else if (event.key === 'End') { event.preventDefault(); setPly(moves.length); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moves.length]);

  const applyMove = (move: CoordinateMove): boolean => {
    const candidates = legalMoves(position).filter(item => item.from === move.from && item.to === move.to);
    if (candidates.length === 0) return false;
    if (candidates.some(item => item.promotion) && !move.promotion) {
      setPromotion({ from: move.from, to: move.to });
      return false;
    }
    const exact = candidates.find(item => item.promotion === move.promotion) ?? candidates[0]!;
    const transition = applyCoordinateMove(position, exact);
    const nextMove: AnalysisMove = {
      uci: coordinateText(exact),
      san: transition.san,
      fenAfter: transition.position.fen,
      from: exact.from,
      to: exact.to,
    };
    const nextMoves = [...moves.slice(0, ply), nextMove];
    setMoves(nextMoves);
    setPly(nextMoves.length);
    return true;
  };

  const playUci = (uci: string) => {
    if (uci.length < 4) return;
    const from = uci.slice(0, 2) as CoordinateMove['from'];
    const to = uci.slice(2, 4) as CoordinateMove['to'];
    const promo = uci[4] as Promotion | undefined;
    applyMove(promo ? { from, to, promotion: promo } : { from, to });
  };

  const boardArrows = useMemo<readonly BoardAutoShape[]>(() => {
    if (!engineOn || !analysis) return [];
    const shapes: BoardAutoShape[] = [];
    const first = analysis.lines[0]?.firstMove;
    const second = analysis.lines[1]?.firstMove;
    if (first) shapes.push({ orig: first.from, dest: first.to, brush: 'green' });
    if (second && (second.from !== first?.from || second.to !== first?.to)) {
      shapes.push({ orig: second.from, dest: second.to, brush: 'blue' });
    }
    return shapes;
  }, [engineOn, analysis]);

  const copyValue = (kind: 'fen' | 'pgn') => {
    const value = kind === 'fen'
      ? currentFen
      : exportPgn({
          white: whiteLabel,
          black: blackLabel,
          startingFen,
          moves: activeMoves.map(m => ({ san: m.san, fenAfter: m.fenAfter })),
          result: '*',
        });
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(value).then(() => {
        setCopied(kind);
        window.setTimeout(() => setCopied(null), 1800);
      }).catch(() => undefined);
    }
  };

  const moveRows = useMemo(() => {
    const start = parsePosition(startingFen);
    if (!moves.length) return [];
    const rows = [];
    const offset = start.sideToMove === 'b' ? 1 : 0;
    for (let i = -offset; i < moves.length; i += 2) {
      rows.push({
        number: Number(start.fullmoveNumber) + (i + offset) / 2,
        white: moves[i],
        whitePly: i + 1,
        black: moves[i + 1],
        blackPly: i + 2,
      });
    }
    return rows;
  }, [moves, startingFen]);

  return (
    <section className="focus-page studio-page" aria-label="Analysis board">
      <div className="panel-heading studio-heading">
        <div className="studio-heading-copy">
          <h2 ref={headingRef} tabIndex={-1}>Analysis board</h2>
          <p>{opening ?? `${whiteLabel} vs ${blackLabel}`}</p>
        </div>
        <div className="button-row">
          <button type="button" className="button quiet" onClick={() => copyValue('fen')}>{copied === 'fen' ? 'FEN copied' : 'Copy FEN'}</button>
          <button type="button" className="button quiet" onClick={() => copyValue('pgn')}>{copied === 'pgn' ? 'PGN copied' : 'Copy PGN'}</button>
          <button type="button" className="button secondary" onClick={() => onPlayFromHere(currentFen)}>Play from here</button>
          <IconButton icon="close" label="Close analysis" onClick={onClose} />
        </div>
      </div>

      <div className="studio-board-layout">
        <div className="studio-board-column">
          <div className="playing-board with-evaluation">
            <EvaluationBar orientation={orientation} startingFen={startingFen} moves={activeMoves.map(m => m.uci).join(' ')} />
            <ChessBoard
              orientation={orientation}
              model={{ position, identity: `analysis/${startingFen}/${ply}` }}
              disabled={promotion !== null}
              visible
              onMove={move => Promise.resolve(applyMove(move))}
              view={{ position, lastMove }}
              premoveColor={null}
              allowPremove={false}
              autoShapes={boardArrows}
            />
            {promotion && (
              <section className="promotion-panel" aria-label="Promotion">
                <div className="promotion-options">
                  {PROMOTIONS.map(piece => (
                    <button className="button quiet" type="button" key={piece.value} aria-label={piece.label}
                      onClick={() => { const p = promotion; setPromotion(null); applyMove({ ...p, promotion: piece.value }); }}>
                      <img alt="" width="36" height="36" src={pieceImage(position.sideToMove, piece.value, pieceStyle)} />
                    </button>
                  ))}
                  <IconButton icon="close" label="Cancel promotion" onClick={() => setPromotion(null)} />
                </div>
              </section>
            )}
          </div>
          <div className="studio-nav with-eval-offset" aria-label="Analysis navigation">
            <IconButton icon="first" label="First position" disabled={ply === 0} onClick={() => setPly(0)} />
            <IconButton icon="back" label="Previous move" disabled={ply === 0} onClick={() => setPly(v => Math.max(0, v - 1))} />
            <span className="studio-nav-counter">{ply} / {moves.length}</span>
            <IconButton icon="next" label="Next move" disabled={ply === moves.length} onClick={() => setPly(v => Math.min(moves.length, v + 1))} />
            <IconButton icon="last" label="Last move" disabled={ply === moves.length} onClick={() => setPly(moves.length)} />
            <IconButton icon="flip" label="Flip board" onClick={() => setOrientation(s => s === 'white' ? 'black' : 'white')} />
          </div>
        </div>

        <aside className="studio-inspector" aria-label="Engine and variations">
          <div className="studio-section studio-section-flush">
            <div className="studio-section-head">
              <h3>Stockfish lines</h3>
              <div className="studio-section-tools">
                <select aria-label="Number of engine lines" value={multiPvCount} onChange={e => setMultiPvCount(Number(e.target.value))}>
                  <option value={1}>1 line</option>
                  <option value={2}>2 lines</option>
                  <option value={3}>3 lines</option>
                </select>
                <button type="button" className="button quiet" onClick={() => { setResult(null); setEngineOn(v => !v); }}>{engineOn ? 'Pause' : 'Resume'}</button>
              </div>
            </div>
            <p className="studio-muted studio-empty-pad">{engineOn ? engineStatus : 'Engine paused.'}</p>
            {engineOn && analysis && analysis.lines.length > 0 && (
              <div className="multipv-list">
                {analysis.lines.map(line => (
                  <button key={line.rank} type="button" className="multipv-row" onClick={() => { if (line.pvUci[0]) playUci(line.pvUci[0]); }}>
                    <span className="multipv-score">{line.scoreLabel}</span>
                    <span className="multipv-pv">{line.pvSan.join(' ') || line.pvUci.slice(0, 6).join(' ')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="studio-section studio-section-flush">
            <div className="studio-section-head">
              <h3>Variation moves</h3>
              <div className="studio-section-tools">
                {moves !== initialMoves && (
                  <button type="button" className="button quiet" onClick={() => { setMoves(initialMoves); setPly(initialMoves.length); }}>Reset</button>
                )}
                {ply > 0 && (
                  <button type="button" className="button quiet" onClick={() => { setMoves(moves.slice(0, ply - 1)); setPly(ply - 1); }}>Truncate</button>
                )}
              </div>
            </div>
            {moves.length === 0 ? (
              <p className="studio-muted studio-empty-pad">Play on the board or select an engine line.</p>
            ) : (
              <div className="studio-move-scroll">
                <table className="studio-move-table" aria-label="Variation move list">
                  <tbody>
                    {moveRows.map(row => (
                      <tr key={row.number}>
                        <th scope="row">{row.number}.</th>
                        <td>
                          {row.white ? (
                            <button type="button" className="studio-move-btn" aria-current={ply === row.whitePly ? 'step' : undefined} onClick={() => setPly(row.whitePly)}>
                              {row.white.san}
                            </button>
                          ) : '…'}
                        </td>
                        <td>
                          {row.black ? (
                            <button type="button" className="studio-move-btn" aria-current={ply === row.blackPly ? 'step' : undefined} onClick={() => setPly(row.blackPly)}>
                              {row.black.san}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
