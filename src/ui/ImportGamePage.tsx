import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, FormEvent } from 'react';
import { createRepetitionLedger, observeEndingFacts, parsePosition } from '../rules/index.js';
import { describeImportedGame, importPgn, MAX_PGN_BYTES, PgnImportError } from '../import/pgn.js';
import type { ImportedGame, ImportSource } from '../import/pgn.js';
import { fetchLinkedPgn, GameLinkError, parseGameLink } from '../import/links.js';
import { resultText } from '../recap/timeline.js';
import type { AppliedMoveV1 } from '../storage/index.js';
import { ChessBoard } from './ChessBoard.js';
import { IconButton } from './Icon.js';
import { MoveList } from './MoveList.js';
import './import-game.css';

/** What the import screen shows; the page keeps it so returning from a video or review lands on the same move. */
export interface ImportSession {
  readonly games: readonly ImportedGame[];
  readonly index: number;
  /** The selected position: the number of moves played, 0 for the start. */
  readonly ply: number;
}

interface Props {
  readonly session: ImportSession | null;
  readonly orientation: 'white' | 'black';
  readonly onSession: (session: ImportSession | null) => void;
  readonly onContinue: (game: ImportedGame, ply: number) => void;
  readonly onVideo: (game: ImportedGame) => void;
  readonly onReview: (game: ImportedGame) => void;
  readonly onClose: () => void;
}

const noMove = async () => false;

/** Import problems are already written for the screen; anything else gets a plain fallback. */
function importError(error: unknown): string {
  return error instanceof PgnImportError || error instanceof GameLinkError ? error.message : 'That game could not be imported. Check the text and retry.';
}

export default function ImportGamePage({ session, orientation: initialOrientation, onSession, onContinue, onVideo, onReview, onClose }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [orientation, setOrientation] = useState(initialOrientation);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => { heading.current?.focus(); return () => request.current?.abort(); }, []);

  const game = session ? session.games[session.index] ?? null : null;
  const ply = session?.ply ?? 0;
  const select = (next: number) => {
    if (!session || !game) return;
    onSession({ ...session, ply: Math.max(0, Math.min(game.moves.length, next)) });
  };
  useEffect(() => {
    if (!game) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); select(ply + (event.key === 'ArrowLeft' ? -1 : 1)); }
      else if (event.key === 'Home') { event.preventDefault(); select(0); }
      else if (event.key === 'End') { event.preventDefault(); select(game.moves.length); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function load(source: string, kind: ImportSource = 'pgn'): Promise<void> {
    request.current?.abort();
    setError('');
    const link = parseGameLink(source);
    let pgn = source;
    if (link) {
      const controller = new AbortController();
      request.current = controller;
      setLoading(true);
      try { pgn = await fetchLinkedPgn(link, { signal: controller.signal }); }
      catch (failure) {
        if (!controller.signal.aborted) setError(importError(failure));
        return;
      } finally { if (request.current === controller) { request.current = null; setLoading(false); } }
      kind = link.site;
    }
    try {
      const games = importPgn(pgn, kind);
      const first = games[0]!;
      // Open on the last move: the usual place to continue a game from.
      onSession({ games, index: 0, ply: first.moves.length });
      setText('');
    } catch (failure) { setError(importError(failure)); }
  }
  function submit(event: FormEvent<HTMLFormElement>): void { event.preventDefault(); void load(text); }
  async function readFile(chosen: File | undefined): Promise<void> {
    if (!chosen) return;
    if (chosen.size > MAX_PGN_BYTES) { setError('That file is larger than 2 MB.'); return; }
    try { await load(await chosen.text()); } catch { setError('That file could not be read.'); }
  }
  function drop(event: DragEvent<HTMLElement>): void {
    const dropped = event.dataTransfer.files[0];
    if (!dropped) return;
    event.preventDefault();
    void readFile(dropped);
  }

  const moves = useMemo<readonly AppliedMoveV1[]>(() => game?.moves.map((move, index) => ({
    moveId: `${game.id}-${index}`, from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), promotion: move.uci[4] ?? null,
    san: move.san, fenBefore: move.fenBefore, fenAfter: move.fenAfter, eventId: game.id,
  })) ?? [], [game]);
  const shown = game && ply > 0 ? game.moves[ply - 1] : undefined;
  const fen = shown?.fenAfter ?? game?.startingFen ?? null;
  const position = useMemo(() => fen ? parsePosition(fen) : null, [fen]);
  // A finished position has nothing to continue; checkmate and stalemate end play at once.
  const finished = useMemo(() => {
    if (!position) return false;
    const facts = observeEndingFacts(position, createRepetitionLedger(position));
    return facts.checkmate || facts.stalemate;
  }, [position]);

  if (!game || !position || !session) {
    return <section className="focus-page import-page" aria-label="Import game">
      <div className="panel-heading"><h2 ref={heading} tabIndex={-1}>Import game</h2><IconButton icon="close" label="Close import" onClick={onClose} /></div>
      <form className="import-source" onSubmit={submit} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={drop}>
        <label htmlFor="import-text">PGN or game link</label>
        <textarea id="import-text" rows={9} value={text} spellCheck={false} autoCapitalize="none" autoComplete="off"
          placeholder="https://lichess.org/…" onChange={event => { setText(event.target.value); setError(''); }} />
        <div className="import-source-actions">
          <button className="button primary" type="submit" disabled={loading || !text.trim()}>{loading ? 'Importing…' : 'Import'}</button>
          <button className="button quiet" type="button" disabled={loading} onClick={() => file.current?.click()}>Choose file</button>
          <input ref={file} type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain" hidden
            onChange={event => { void readFile(event.target.files?.[0]); event.target.value = ''; }} />
        </div>
        {error && <p className="import-error" role="alert">{error}</p>}
      </form>
    </section>;
  }

  const last = shown ? { from: shown.uci.slice(0, 2), to: shown.uci.slice(2, 4) } : null;
  const upper = orientation === 'white' ? 'black' : 'white';
  return <section className="focus-page import-page" aria-label="Import game">
    <div className="panel-heading import-heading">
      <div><h2 ref={heading} tabIndex={-1}>Import game</h2><p>{describeImportedGame(game)}</p></div>
      <IconButton icon="close" label="Close import" onClick={onClose} />
    </div>
    <div className="import-layout">
      <div className="import-board-column">
        <div className="import-player">{game.players[upper]}</div>
        <ChessBoard orientation={orientation} model={{ position, identity: `${game.id}/${ply}` }} disabled visible onMove={noMove}
          view={{ position, lastMove: last }} premoveColor={null} allowPremove={false} />
        <div className="import-player import-player-bottom"><span>{game.players[orientation]}</span>
          <IconButton icon="flip" label="Flip board" onClick={() => setOrientation(side => side === 'white' ? 'black' : 'white')} /></div>
        <div className="import-navigation" aria-label="Move navigation">
          <IconButton icon="first" label="First position" disabled={ply === 0} onClick={() => select(0)} />
          <IconButton icon="back" label="Previous move" disabled={ply === 0} onClick={() => select(ply - 1)} />
          <span>{ply} / {game.moves.length}</span>
          <IconButton icon="next" label="Next move" disabled={ply === game.moves.length} onClick={() => select(ply + 1)} />
          <IconButton icon="last" label="Last move" disabled={ply === game.moves.length} onClick={() => select(game.moves.length)} />
        </div>
      </div>
      <div className="import-panel">
        {session.games.length > 1 && <label className="import-game-picker">Game
          <select value={session.index} onChange={event => {
            const index = Number(event.target.value);
            onSession({ ...session, index, ply: session.games[index]?.moves.length ?? 0 });
          }}>{session.games.map((entry, index) => <option key={index} value={index}>{index + 1}. {describeImportedGame(entry)}</option>)}</select>
        </label>}
        <div className="import-summary">
          <strong>{shown ? shown.label : 'Start'}</strong>
          <span>{resultText(game.result)}{game.event ? ` · ${game.event}` : ''}</span>
          {game.warning && <p role="status">{game.warning}</p>}
        </div>
        <div className="import-actions">
          <button className="button primary" type="button" disabled={finished} onClick={() => onContinue(game, ply)}>Continue from here</button>
          <button className="button secondary" type="button" disabled={game.moves.length === 0} onClick={() => onVideo(game)}>Make video</button>
          <button className="button secondary" type="button" disabled={game.moves.length === 0} onClick={() => onReview(game)}>Review</button>
        </div>
        <div className="import-moves" id="import-moves">
          {moves.length > 0 ? <MoveList moves={moves} selectedPly={ply} visible onSelect={select} /> : <p>No moves</p>}
        </div>
        <button className="button quiet import-again" type="button" onClick={() => { onSession(null); setError(''); }}>Import another</button>
      </div>
    </div>
  </section>;
}
