import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { parsePosition } from '../rules/index.js';
import { parsePgn } from '../pgn/index.js';
import type { ParsedPgnGame } from '../pgn/index.js';
import { detectOpening, formatOpening } from '../openings/index.js';
import type { GameReplay } from '../review/replay.js';
import { ChessBoard } from './ChessBoard.js';
import { IconButton } from './Icon.js';
import './studio-pages.css';

const SAMPLE_PGN = `[Event "Opera Game"]
[Site "Paris"]
[Date "1858.11.02"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6
7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7
12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7
16. Qb8+ Nxb8 17. Rd8# 1-0`;

export interface PgnImportPageProps {
  readonly onClose: () => void;
  readonly onReview: (replay: GameReplay) => void;
  readonly onMakeVideo: (replay: GameReplay) => void;
  readonly onAnalyze: (parsed: ParsedPgnGame) => void;
  readonly onPlayFromFen: (fen: string) => void;
}

export default function PgnImportPage({ onClose, onReview, onMakeVideo, onAnalyze, onPlayFromFen }: PgnImportPageProps) {
  const [text, setText] = useState('');
  const [fileError, setFileError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const parsed = useMemo<{ game: ParsedPgnGame | null; error: string }>(() => {
    if (!text.trim()) return { game: null, error: '' };
    try {
      return { game: parsePgn(text), error: '' };
    } catch (reason) {
      return { game: null, error: reason instanceof Error ? reason.message : 'Could not parse PGN.' };
    }
  }, [text]);

  const opening = useMemo(() => parsed.game ? formatOpening(detectOpening(parsed.game.moves, parsed.game.startingFen)) : null, [parsed.game]);
  const previewPos = useMemo(() => parsed.game ? parsePosition(parsed.game.finalFen) : null, [parsed.game]);
  const lastMove = parsed.game?.moves.at(-1)
    ? { from: parsed.game.moves.at(-1)!.uci.slice(0, 2), to: parsed.game.moves.at(-1)!.uci.slice(2, 4) }
    : null;

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) { setFileError('PGN file is larger than 512 KB.'); return; }
    setFileError('');
    void file.text().then(content => setText(content)).catch(() => setFileError('Could not read file.'));
  };

  return (
    <section className="focus-page studio-page" aria-label="Import PGN">
      <div className="panel-heading studio-heading">
        <div className="studio-heading-copy">
          <h2>Import PGN</h2>
          <p>Paste or upload a PGN to review, analyze, or export video.</p>
        </div>
        <IconButton icon="close" label="Close PGN import" onClick={onClose} />
      </div>

      <div className="studio-split-frame">
        <div className="studio-pane">
          <div className="studio-section-head">
            <label htmlFor="pgn-import-textarea"><strong>PGN movetext</strong></label>
            <div className="studio-section-tools">
              <button type="button" className="button quiet" onClick={() => setText(SAMPLE_PGN)}>Load Opera Game</button>
              <button type="button" className="button quiet" onClick={() => fileRef.current?.click()}>Upload .pgn</button>
              <input ref={fileRef} type="file" accept=".pgn,.txt,text/plain" hidden onChange={onFile} />
            </div>
          </div>
          <textarea
            id="pgn-import-textarea"
            className="pgn-textarea"
            rows={14}
            placeholder="[White &quot;Alice&quot;]&#10;[Black &quot;Bob&quot;]&#10;&#10;1. e4 e5 2. Nf3 Nc6 ..."
            spellCheck={false}
            value={text}
            onChange={event => { setFileError(''); setText(event.target.value); }}
          />
          {(fileError || parsed.error) && <p className="studio-error" role="alert">{fileError || parsed.error}</p>}
        </div>

        <div className="studio-pane">
          <div className="studio-section-head">
            <h3>Game preview</h3>
            {parsed.game && <span className="studio-muted">{parsed.game.moves.length} plies{opening ? ` · ${opening}` : ''}</span>}
          </div>
          {parsed.game && previewPos ? (
            <>
              <p className="studio-game-title"><strong>{parsed.game.white}</strong> vs <strong>{parsed.game.black}</strong> · {parsed.game.resultToken}</p>
              <div className="studio-mini-board">
                <ChessBoard
                  orientation="white"
                  model={{ position: previewPos, identity: `pgn-preview/${parsed.game.replay.gameId}` }}
                  disabled
                  visible
                  onMove={() => Promise.resolve(false)}
                  view={{ position: previewPos, lastMove }}
                  premoveColor={null}
                  allowPremove={false}
                />
              </div>
              <div className="studio-pgn-actions">
                <button type="button" className="button primary" onClick={() => onReview(parsed.game!.replay)}>Review game</button>
                <button type="button" className="button secondary" onClick={() => onMakeVideo(parsed.game!.replay)}>Make a video</button>
                <button type="button" className="button secondary" onClick={() => onAnalyze(parsed.game!)}>Open analysis</button>
                <button type="button" className="button quiet" onClick={() => onPlayFromFen(parsed.game!.finalFen)}>Play from here</button>
              </div>
            </>
          ) : (
            <p className="studio-muted">Paste or upload a valid PGN on the left to preview the position and open it in Review or Analysis.</p>
          )}
        </div>
      </div>
    </section>
  );
}
