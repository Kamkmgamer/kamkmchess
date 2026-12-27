import { useEffect, useMemo, useRef, useState } from 'react';
import { applyCoordinateMove, createRepetitionLedger, observeEndingFacts, parsePosition, recordPosition } from '../rules/index.js';
import type { CoordinateMove, Square } from '../rules/index.js';
import { randomChess960 } from '../rules/chess960.js';
import { CURATED_OPENING_SUITE } from '../openings/index.js';
import { BROWSER_ENGINES, ENGINE_ELO_PRESETS, searchBrowserEngine } from '../engines/browser.js';
import type { BrowserEngineId, BrowserEngineSettings } from '../engines/browser.js';
import { coordinateText } from '../review/replay.js';
import type { GameReplay, ReplayMove } from '../review/replay.js';
import { exportPgn } from '../pgn/index.js';
import { readPrivateAgentCatalog } from '../accounts/agent-catalog.js';
import type { PrivateAgentEntry } from '../accounts/agent-catalog.js';
import type { ConnectionNamespace, ConnectionStore } from '../providers/connections/index.js';
import {
  createAnthropicMessagesDecoder,
  createChatCompletionsDecoder,
  createResponsesDecoder,
  encodeAnthropicMessagesRequest,
  encodeChatCompletionsRequest,
  encodeResponsesRequest,
} from '../providers/protocols/index.js';
import type { ProtocolGenerationConfig, ProviderProtocol } from '../providers/protocols/index.js';
import { hasCurrentDisclosureConsent, prepareGenerationRequest } from '../providers/connections/index.js';
import { fetchProvider } from '../providers/transport.js';
import { classifyCompletedAnswer } from '../moves/index.js';
import { ChessBoard } from './ChessBoard.js';
import { EvaluationBar } from './EvaluationBar.js';
import { IconButton } from './Icon.js';
import './studio-pages.css';

const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

type Contender =
  | { readonly kind: 'engine'; readonly label: string; readonly settings: BrowserEngineSettings }
  | { readonly kind: 'ai'; readonly label: string; readonly entry: PrivateAgentEntry };

interface CompletedSeriesGame {
  readonly round: number;
  readonly whiteName: string;
  readonly blackName: string;
  readonly whiteIsA: boolean;
  readonly winner: 'white' | 'black' | 'draw';
  readonly reason: 'checkmate' | 'stalemate' | 'threefold-repetition' | 'fifty-move-rule' | 'dead-position' | 'illegal-move' | 'resignation';
  readonly illegalMovesA: number;
  readonly illegalMovesB: number;
  readonly replay: GameReplay;
  readonly pgn: string;
}

export interface GauntletPageProps {
  readonly connectionStore: Promise<ConnectionStore>;
  readonly namespace: ConnectionNamespace;
  readonly onClose: () => void;
  readonly onReview: (replay: GameReplay) => void;
  readonly onMakeVideo: (replay: GameReplay) => void;
}

async function askAiForMove(options: {
  store: ConnectionStore;
  namespace: ConnectionNamespace;
  entry: PrivateAgentEntry;
  fen: string;
  sanHistory: readonly string[];
  side: 'white' | 'black';
  retryNote: string;
  signal: AbortSignal;
}): Promise<{ move?: CoordinateMove; resign?: boolean }> {
  const { store, namespace, entry, fen, sanHistory, side, retryNote, signal } = options;
  const profile = await store.getProfile(namespace, entry.selection.connectionId);
  if (!profile) throw new Error('Saved AI connection is missing.');
  const disclosure = await store.getDisclosureChoice(namespace, profile);
  if (!hasCurrentDisclosureConsent(profile, disclosure)) throw new Error('Allow this connection in New game first.');
  const creds = await store.resolveCredentials(namespace, profile);
  if (creds.status !== 'bound') throw new Error('API key is missing for this AI connection.');

  const protocol: ProviderProtocol = profile.protocol === 'messages' ? 'anthropic-messages' : profile.protocol;
  const config: ProtocolGenerationConfig = { model: entry.selection.modelRoutingId, maxOutputTokens: 1024, temperature: 0.2 };
  const payload = JSON.stringify({
    fen,
    sideToMove: side,
    moves: sanHistory.join(' '),
    ...(retryNote ? { feedback: retryNote } : {}),
  });
  const history = {
    instructions: 'Play chess as sideToMove in the given FEN. Reply with only a JSON object {"move":"<from><to>[q|r|b|n]","plan":"<brief plan>"} or {"resign":true}.',
    records: [{ id: `turn-${sanHistory.length}`, role: 'user' as const, text: payload }],
  };
  const encoded = protocol === 'anthropic-messages'
    ? encodeAnthropicMessagesRequest(history, config)
    : protocol === 'responses'
      ? encodeResponsesRequest(history, config)
      : encodeChatCompletionsRequest(history, config);
  const prepared = prepareGenerationRequest(profile, creds.credentials, JSON.stringify(encoded.body), config);
  const response = await fetchProvider(prepared.url, { ...prepared.init, signal });
  if (!response.ok) throw new Error(`Provider HTTP ${response.status}`);
  const decoder = protocol === 'anthropic-messages'
    ? createAnthropicMessagesDecoder({ httpStatus: response.status })
    : protocol === 'responses'
      ? createResponsesDecoder({ httpStatus: response.status })
      : createChatCompletionsDecoder({ httpStatus: response.status });
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        if (signal.aborted) throw new DOMException('Stopped.', 'AbortError');
        const chunk = await reader.read();
        if (chunk.done) break;
        decoder.push(chunk.value);
      }
    } finally { reader.releaseLock(); }
  } else {
    decoder.push(new TextEncoder().encode(await response.text()));
  }
  const result = decoder.finish();
  const parsed = classifyCompletedAnswer({ answerText: result.answerText, position: parsePosition(fen) });
  if (parsed.kind === 'resignation') return { resign: true };
  if (parsed.kind === 'move') return { move: parsed.move };
  return {};
}

interface SeriesCallbacks {
  readonly onRoundStart: (round: number, startFen: string, label: string) => void;
  readonly onMovePlayed: (fen: string, movesUci: readonly string[], last: { from: string; to: string }) => void;
  readonly onGameComplete: (game: CompletedSeriesGame) => void;
}

async function runGauntletSeries(
  params: {
    readonly store: ConnectionStore;
    readonly namespace: ConnectionNamespace;
    readonly contenderA: Contender;
    readonly contenderB: Contender;
    readonly gameCount: number;
    readonly startMode: 'standard' | 'openings' | 'chess960';
    readonly signal: AbortSignal;
  },
  callbacks: SeriesCallbacks,
): Promise<void> {
  const { store, namespace, contenderA, contenderB, gameCount, startMode, signal } = params;
  for (let g = 0; g < gameCount; g += 1) {
    if (signal.aborted) break;
    const whiteIsA = g % 2 === 0;
    const whiteSeat = whiteIsA ? contenderA : contenderB;
    const blackSeat = whiteIsA ? contenderB : contenderA;
    const openingPreset = startMode === 'openings'
      ? CURATED_OPENING_SUITE[Math.floor(g / 2) % CURATED_OPENING_SUITE.length]!
      : null;
    const startFen = startMode === 'chess960'
      ? randomChess960().fen
      : openingPreset?.fen ?? STANDARD_FEN;

    callbacks.onRoundStart(
      g + 1,
      startFen,
      `Game ${g + 1}/${gameCount}: ${whiteSeat.label} (W) vs ${blackSeat.label} (B)${openingPreset ? ` · ${openingPreset.name}` : ''}`,
    );

    let position = parsePosition(startFen);
    let ledger = createRepetitionLedger(position);
    const replayMoves: ReplayMove[] = [];
    let winner: 'white' | 'black' | 'draw' | null = null;
    let reason: CompletedSeriesGame['reason'] = 'checkmate';
    let illegalA = 0;
    let illegalB = 0;

    while (!signal.aborted && replayMoves.length < 180) {
      const isWhiteTurn = position.sideToMove === 'w';
      const activeSeat = isWhiteTurn ? whiteSeat : blackSeat;
      const activeIsA = isWhiteTurn === whiteIsA;
      let chosen: CoordinateMove | null = null;

      if (activeSeat.kind === 'engine') {
        const res = await searchBrowserEngine(
          activeSeat.settings,
          { startingFen: startFen, moves: replayMoves.map(m => m.uci) },
          signal,
        );
        chosen = {
          from: res.move.slice(0, 2) as Square,
          to: res.move.slice(2, 4) as Square,
          ...(res.move[4] ? { promotion: res.move[4] as 'q' | 'r' | 'b' | 'n' } : {}),
        };
      } else {
        let retryNote = '';
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const reply = await askAiForMove({
            store,
            namespace,
            entry: activeSeat.entry,
            fen: position.fen,
            sanHistory: replayMoves.map(m => m.san),
            side: isWhiteTurn ? 'white' : 'black',
            retryNote,
            signal,
          });
          if (reply.resign) {
            winner = isWhiteTurn ? 'black' : 'white';
            reason = 'resignation';
            break;
          }
          if (reply.move) {
            try {
              applyCoordinateMove(position, reply.move);
              chosen = reply.move;
              break;
            } catch {
              if (activeIsA) illegalA += 1; else illegalB += 1;
              retryNote = `Move ${coordinateText(reply.move)} is illegal in this position. Choose a legal move.`;
            }
          } else {
            if (activeIsA) illegalA += 1; else illegalB += 1;
            retryNote = 'Reply with valid JSON containing a legal coordinate move.';
          }
        }
        if (!chosen && !winner) {
          winner = isWhiteTurn ? 'black' : 'white';
          reason = 'illegal-move';
          break;
        }
      }

      if (winner || !chosen) break;
      const transition = applyCoordinateMove(position, chosen);
      const uci = coordinateText(chosen);
      replayMoves.push(Object.freeze({
        uci,
        san: transition.san,
        label: `${position.fullmoveNumber}${position.sideToMove === 'w' ? '.' : '...'}${transition.san}`,
        side: isWhiteTurn ? 'white' : 'black',
        fenBefore: position.fen,
        fenAfter: transition.position.fen,
        capture: transition.isCapture,
      }));
      position = transition.position;
      ledger = recordPosition(ledger, position);
      callbacks.onMovePlayed(position.fen, replayMoves.map(m => m.uci), { from: chosen.from, to: chosen.to });

      const facts = observeEndingFacts(position, ledger);
      if (facts.checkmate) {
        winner = position.sideToMove === 'w' ? 'black' : 'white';
        reason = 'checkmate';
        break;
      }
      if (facts.stalemate) { winner = 'draw'; reason = 'stalemate'; break; }
      if (facts.insufficientMaterial) { winner = 'draw'; reason = 'dead-position'; break; }
      if (facts.thirdRepetition) { winner = 'draw'; reason = 'threefold-repetition'; break; }
      if (facts.hundredHalfmoves) { winner = 'draw'; reason = 'fifty-move-rule'; break; }
    }

    if (signal.aborted) break;
    if (!winner) { winner = 'draw'; reason = 'fifty-move-rule'; }

    const now = Date.now();
    const replay: GameReplay = Object.freeze({
      gameId: `gauntlet-${now}-${g + 1}`,
      scope: 'gauntlet',
      lineId: `round-${g + 1}`,
      startingFen: startFen,
      moves: Object.freeze(replayMoves),
      result: Object.freeze({ kind: 'final', winner, reason, decidedAtMs: now, eventId: `gauntlet-${g + 1}` }),
      players: Object.freeze({ white: whiteSeat.label, black: blackSeat.label }),
    });
    const pgn = exportPgn({
      event: `kamkm chess Match Series (Round ${g + 1})`,
      round: String(g + 1),
      white: whiteSeat.label,
      black: blackSeat.label,
      startingFen: startFen,
      moves: replayMoves.map(m => ({ san: m.san, fenAfter: m.fenAfter })),
      result: winner === 'white' ? '1-0' : winner === 'black' ? '0-1' : '1/2-1/2',
      termination: reason,
    });
    callbacks.onGameComplete({
      round: g + 1,
      whiteName: whiteSeat.label,
      blackName: blackSeat.label,
      whiteIsA,
      winner,
      reason,
      illegalMovesA: illegalA,
      illegalMovesB: illegalB,
      replay,
      pgn,
    });
  }
}

export default function GauntletPage({ connectionStore, namespace, onClose, onReview, onMakeVideo }: GauntletPageProps) {
  const [aiCatalog, setAiCatalog] = useState<readonly PrivateAgentEntry[]>([]);
  const [kindA, setKindA] = useState<'engine' | 'ai'>('engine');
  const [kindB, setKindB] = useState<'engine' | 'ai'>('engine');
  const [aiIdA, setAiIdA] = useState('');
  const [aiIdB, setAiIdB] = useState('');
  const [engineIdA, setEngineIdA] = useState<BrowserEngineId>('stockfish-lite');
  const [engineIdB, setEngineIdB] = useState<BrowserEngineId>('stockfish-lite');
  const [eloA, setEloA] = useState<string>('1800');
  const [eloB, setEloB] = useState<string>('1500');
  const [thinkMs, setThinkMs] = useState(250);
  const [gameCount, setGameCount] = useState(4);
  const [startMode, setStartMode] = useState<'standard' | 'openings' | 'chess960'>('openings');

  const [running, setRunning] = useState(false);
  const [round, setRound] = useState(0);
  const [liveFen, setLiveFen] = useState(STANDARD_FEN);
  const [liveStartFen, setLiveStartFen] = useState(STANDARD_FEN);
  const [liveMoves, setLiveMoves] = useState<readonly string[]>([]);
  const [liveLast, setLiveLast] = useState<{ from: string; to: string } | null>(null);
  const [liveLabel, setLiveLabel] = useState('Configure two automated contenders and start a series.');
  const [games, setGames] = useState<readonly CompletedSeriesGame[]>([]);
  const [error, setError] = useState('');
  const [copiedPgn, setCopiedPgn] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void readPrivateAgentCatalog({ connectionStore, namespace })
      .then(list => {
        if (!active) return;
        setAiCatalog(list);
        if (list[0]) { setAiIdA(list[0].id); setAiIdB(list[1]?.id ?? list[0].id); }
      })
      .catch(() => undefined);
    return () => { active = false; controllerRef.current?.abort(); };
  }, [connectionStore, namespace]);

  const contenderA: Contender | null = useMemo(() => {
    if (kindA === 'ai') {
      const entry = aiCatalog.find(e => e.id === aiIdA);
      return entry ? { kind: 'ai', label: entry.displayName, entry } : null;
    }
    const elo = eloA ? Number(eloA) : undefined;
    return {
      kind: 'engine',
      label: `${BROWSER_ENGINES[engineIdA].name}${elo ? ` (${elo})` : ''}`,
      settings: { engineId: engineIdA, hashMb: 16, moveTimeMs: thinkMs, ...(elo ? { elo } : {}) },
    };
  }, [kindA, aiCatalog, aiIdA, engineIdA, eloA, thinkMs]);

  const contenderB: Contender | null = useMemo(() => {
    if (kindB === 'ai') {
      const entry = aiCatalog.find(e => e.id === aiIdB);
      return entry ? { kind: 'ai', label: entry.displayName, entry } : null;
    }
    const elo = eloB ? Number(eloB) : undefined;
    return {
      kind: 'engine',
      label: `${BROWSER_ENGINES[engineIdB].name}${elo ? ` (${elo})` : ''}`,
      settings: { engineId: engineIdB, hashMb: 16, moveTimeMs: thinkMs, ...(elo ? { elo } : {}) },
    };
  }, [kindB, aiCatalog, aiIdB, engineIdB, eloB, thinkMs]);

  const totals = useMemo(() => {
    let a = 0, b = 0, draws = 0, illegalA = 0, illegalB = 0;
    for (const g of games) {
      illegalA += g.illegalMovesA;
      illegalB += g.illegalMovesB;
      if (g.winner === 'draw') { draws += 1; a += 0.5; b += 0.5; }
      else if ((g.winner === 'white') === g.whiteIsA) a += 1;
      else b += 1;
    }
    return { a, b, draws, illegalA, illegalB };
  }, [games]);

  const handleStart = async () => {
    if (!contenderA || !contenderB || running) return;
    controllerRef.current?.abort();
    const abort = new AbortController();
    controllerRef.current = abort;
    setRunning(true);
    setError('');
    setGames([]);
    try {
      const store = await connectionStore;
      await runGauntletSeries(
        { store, namespace, contenderA, contenderB, gameCount, startMode, signal: abort.signal },
        {
          onRoundStart: (nextRound, startFen, label) => {
            setRound(nextRound);
            setLiveStartFen(startFen);
            setLiveFen(startFen);
            setLiveMoves([]);
            setLiveLast(null);
            setLiveLabel(label);
          },
          onMovePlayed: (fen, movesUci, last) => {
            setLiveFen(fen);
            setLiveMoves(movesUci);
            setLiveLast(last);
          },
          onGameComplete: game => setGames(current => [...current, game]),
        },
      );
      if (!abort.signal.aborted) setLiveLabel('Match series completed.');
    } catch (reason) {
      if (!abort.signal.aborted) {
        setError(reason instanceof Error ? reason.message : 'Series stopped unexpectedly.');
      }
    } finally {
      setRunning(false);
    }
  };

  const stopSeries = () => {
    controllerRef.current?.abort();
    setRunning(false);
    setLiveLabel('Match series stopped.');
  };

  const copyAllPgn = () => {
    if (games.length === 0 || !navigator.clipboard) return;
    void navigator.clipboard.writeText(games.map(g => g.pgn).join('\n')).then(() => {
      setCopiedPgn(true);
      window.setTimeout(() => setCopiedPgn(false), 1800);
    }).catch(() => undefined);
  };

  const livePosition = useMemo(() => parsePosition(liveFen), [liveFen]);

  return (
    <section className="focus-page studio-page" aria-label="Match series gauntlet">
      <div className="panel-heading studio-heading">
        <div className="studio-heading-copy">
          <h2>Match series</h2>
          <p>Head-to-head automated series with alternating colors and PGN export.</p>
        </div>
        <IconButton icon="close" label="Close match series" onClick={() => { stopSeries(); onClose(); }} />
      </div>

      <div className="studio-board-layout">
        <div className="studio-board-column">
          <div className="playing-board with-evaluation">
            <EvaluationBar orientation="white" startingFen={liveStartFen} moves={liveMoves.join(' ')} />
            <ChessBoard
              orientation="white"
              model={{ position: livePosition, identity: `gauntlet/${round}` }}
              disabled
              visible
              onMove={() => Promise.resolve(false)}
              view={{ position: livePosition, lastMove: liveLast }}
              premoveColor={null}
              allowPremove={false}
            />
          </div>
          <p className="studio-board-status with-eval-offset" role="status">{liveLabel}</p>
          {error && <p className="studio-error with-eval-offset" role="alert">{error}</p>}
        </div>

        <aside className="studio-inspector" aria-label="Series configuration and scoreboard">
          <div className="studio-section">
            <div className="studio-section-head">
              <h3>Series setup</h3>
            </div>

            <div className="gauntlet-group">
              <p className="gauntlet-group-title">Contender A</p>
              <div className={`gauntlet-fields${kindA === 'ai' ? ' two-col' : ''}`}>
                <label>Type
                  <select aria-label="Contender A" disabled={running} value={kindA} onChange={e => setKindA(e.target.value as 'engine' | 'ai')}>
                    <option value="engine">Stockfish</option>
                    {aiCatalog.length > 0 && <option value="ai">AI model</option>}
                  </select>
                </label>
                {kindA === 'engine' ? (
                  <>
                    <label>Engine
                      <select aria-label="Engine A" disabled={running} value={engineIdA} onChange={e => setEngineIdA(e.target.value as BrowserEngineId)}>
                        {(Object.keys(BROWSER_ENGINES) as BrowserEngineId[]).map(id => <option key={id} value={id}>{BROWSER_ENGINES[id].name}</option>)}
                      </select>
                    </label>
                    <label>Strength
                      <select aria-label="Strength A" disabled={running} value={eloA} onChange={e => setEloA(e.target.value)}>
                        {ENGINE_ELO_PRESETS.map(p => <option key={p.label} value={p.elo === undefined ? '' : String(p.elo)}>{p.label}</option>)}
                      </select>
                    </label>
                  </>
                ) : (
                  <label>Model
                    <select aria-label="Model A" disabled={running} value={aiIdA} onChange={e => setAiIdA(e.target.value)}>
                      {aiCatalog.map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
                    </select>
                  </label>
                )}
              </div>
            </div>

            <div className="gauntlet-group">
              <p className="gauntlet-group-title">Contender B</p>
              <div className={`gauntlet-fields${kindB === 'ai' ? ' two-col' : ''}`}>
                <label>Type
                  <select aria-label="Contender B" disabled={running} value={kindB} onChange={e => setKindB(e.target.value as 'engine' | 'ai')}>
                    <option value="engine">Stockfish</option>
                    {aiCatalog.length > 0 && <option value="ai">AI model</option>}
                  </select>
                </label>
                {kindB === 'engine' ? (
                  <>
                    <label>Engine
                      <select aria-label="Engine B" disabled={running} value={engineIdB} onChange={e => setEngineIdB(e.target.value as BrowserEngineId)}>
                        {(Object.keys(BROWSER_ENGINES) as BrowserEngineId[]).map(id => <option key={id} value={id}>{BROWSER_ENGINES[id].name}</option>)}
                      </select>
                    </label>
                    <label>Strength
                      <select aria-label="Strength B" disabled={running} value={eloB} onChange={e => setEloB(e.target.value)}>
                        {ENGINE_ELO_PRESETS.map(p => <option key={p.label} value={p.elo === undefined ? '' : String(p.elo)}>{p.label}</option>)}
                      </select>
                    </label>
                  </>
                ) : (
                  <label>Model
                    <select aria-label="Model B" disabled={running} value={aiIdB} onChange={e => setAiIdB(e.target.value)}>
                      {aiCatalog.map(m => <option key={m.id} value={m.id}>{m.displayName}</option>)}
                    </select>
                  </label>
                )}
              </div>
            </div>

            <div className="gauntlet-group">
              <div className="gauntlet-fields">
                <label>Games
                  <select disabled={running} value={gameCount} onChange={e => setGameCount(Number(e.target.value))}>
                    <option value={2}>2 games</option>
                    <option value={4}>4 games</option>
                    <option value={6}>6 games</option>
                    <option value={10}>10 games</option>
                  </select>
                </label>
                <label>Positions
                  <select aria-label="Starting positions" disabled={running} value={startMode} onChange={e => setStartMode(e.target.value as 'standard' | 'openings' | 'chess960')}>
                    <option value="openings">Openings</option>
                    <option value="chess960">Freestyle 960</option>
                    <option value="standard">Standard</option>
                  </select>
                </label>
                <label>Think
                  <select aria-label="Engine think" disabled={running} value={thinkMs} onChange={e => setThinkMs(Number(e.target.value))}>
                    <option value={100}>0.1s</option>
                    <option value={250}>0.25s</option>
                    <option value={1000}>1s</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="studio-actions">
              {!running ? (
                <button type="button" className="button primary" disabled={!contenderA || !contenderB} onClick={() => void handleStart()}>Start series</button>
              ) : (
                <button type="button" className="button secondary" onClick={stopSeries}>Stop series</button>
              )}
              {games.length > 0 && <button type="button" className="button quiet" onClick={copyAllPgn}>{copiedPgn ? 'Series PGN copied' : 'Copy series PGN'}</button>}
            </div>
          </div>

          <div className="studio-section studio-section-flush">
            <div className="studio-section-head">
              <h3>Scoreboard</h3>
              {(totals.illegalA > 0 || totals.illegalB > 0) && (
                <span className="studio-muted">Retries: {totals.illegalA} / {totals.illegalB}</span>
              )}
            </div>
            <div className="gauntlet-score">
              <div className="gauntlet-score-cell"><span title={contenderA?.label ?? 'A'}>{contenderA?.label ?? 'A'}</span><strong>{totals.a}</strong></div>
              <div className="gauntlet-score-cell"><span>Draws</span><strong>{totals.draws}</strong></div>
              <div className="gauntlet-score-cell"><span title={contenderB?.label ?? 'B'}>{contenderB?.label ?? 'B'}</span><strong>{totals.b}</strong></div>
            </div>
            <div className="gauntlet-games">
              {games.length === 0 ? (
                <p className="studio-muted studio-empty-pad">Completed rounds appear here with Review and Video links.</p>
              ) : games.map(g => (
                <div key={g.round} className="gauntlet-game-row">
                  <span className="gauntlet-game-summary"><strong>#{g.round}</strong> {g.whiteName} vs {g.blackName} · {g.winner === 'draw' ? '½-½' : g.winner === 'white' ? '1-0' : '0-1'} ({g.reason})</span>
                  <div className="studio-section-tools">
                    <button type="button" className="button quiet" onClick={() => onReview(g.replay)}>Review</button>
                    <button type="button" className="button quiet" onClick={() => onMakeVideo(g.replay)}>Video</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
