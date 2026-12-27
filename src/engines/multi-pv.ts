import { applyCoordinateMove, legalMoves, parsePosition } from '../rules/index.js';
import { coordinateText } from '../review/replay.js';
import { BROWSER_ENGINES, BrowserUciEngine, downloadBrowserEngine, isEngineDownloaded } from './browser.js';
import type { BrowserEngineId, EngineProgress } from './browser.js';
import type { ReviewLine } from './review-score.js';
import { formatEvaluation } from './uci-score.js';
import type { EvaluationScore } from './uci-score.js';

export interface AnalyzedLine {
  readonly rank: number;
  readonly depth: number;
  readonly score: EvaluationScore;
  readonly scoreLabel: string;
  readonly pvUci: readonly string[];
  readonly pvSan: readonly string[];
  readonly firstMove: { readonly from: string; readonly to: string } | null;
}

export interface MultiPvSnapshot {
  readonly engineName: string;
  readonly engineId: BrowserEngineId;
  readonly depth: number;
  readonly lines: readonly AnalyzedLine[];
}

export function formatMultiPvLines(fen: string, rawLines: readonly ReviewLine[]): readonly AnalyzedLine[] {
  const root = parsePosition(fen);
  const whiteToMove = root.sideToMove === 'w';
  return rawLines.map(line => {
    const score: EvaluationScore = line.score.kind === 'cp'
      ? { kind: 'cp', value: line.score.value * (whiteToMove ? 1 : -1) }
      : {
          kind: 'mate',
          value: line.score.value * (whiteToMove ? 1 : -1),
          winner: (line.score.value > 0) === whiteToMove ? 'white' : 'black',
        };
    let cursor = root;
    const pvSan: string[] = [];
    for (const uci of line.pv.slice(0, 8)) {
      const match = legalMoves(cursor).find(candidate => coordinateText(candidate) === uci);
      if (!match) break;
      const next = applyCoordinateMove(cursor, match);
      pvSan.push(`${cursor.fullmoveNumber}${cursor.sideToMove === 'w' ? '.' : '...'}${next.san}`);
      cursor = next.position;
    }
    const first = line.pv[0];
    return Object.freeze({
      rank: line.multipv,
      depth: line.depth,
      score,
      scoreLabel: formatEvaluation(score),
      pvUci: Object.freeze([...line.pv]),
      pvSan: Object.freeze(pvSan),
      firstMove: first && first.length >= 4 ? { from: first.slice(0, 2), to: first.slice(2, 4) } : null,
    });
  });
}

/** Dedicated Multi-PV Stockfish worker for the interactive Analysis Board. */
export class MultiPvEvaluator {
  private worker: BrowserUciEngine | null = null;
  private activeEngine: BrowserEngineId | null = null;

  close(): void {
    this.worker?.close();
    this.worker = null;
    this.activeEngine = null;
  }

  async analyze(
    fen: string,
    options: { readonly multiPv?: number; readonly moveTimeMs?: number },
    signal: AbortSignal,
    onUpdate: (snapshot: MultiPvSnapshot) => void,
    onProgress?: (engineName: string, progress?: EngineProgress) => void,
  ): Promise<void> {
    const engineId: BrowserEngineId = await isEngineDownloaded('stockfish-full') ? 'stockfish-full' : 'stockfish-lite';
    const engineName = BROWSER_ENGINES[engineId].name;
    if (signal.aborted) throw new DOMException('Analysis stopped.', 'AbortError');
    const multiPv = Math.min(options.multiPv ?? 3, legalMoves(parsePosition(fen)).length);
    if (multiPv === 0) {
      onUpdate({ engineName, engineId, depth: 0, lines: [] });
      return;
    }
    onProgress?.(engineName);
    const source = await downloadBrowserEngine(engineId, progress => {
      if (!signal.aborted) onProgress?.(engineName, progress);
    }, signal);
    if (signal.aborted) throw new DOMException('Analysis stopped.', 'AbortError');
    if (!this.worker || this.worker.stopped || this.activeEngine !== engineId) {
      this.close();
      this.worker = new BrowserUciEngine(source);
      this.activeEngine = engineId;
    }
    await this.worker.analyzeMultiPv(
      { startingFen: fen, moves: [] },
      { multiPv, moveTimeMs: options.moveTimeMs ?? 2_500, hashMb: 32 },
      (rawLines, name) => {
        if (signal.aborted) return;
        const lines = formatMultiPvLines(fen, rawLines);
        onUpdate({ engineName: name || engineName, engineId, depth: lines[0]?.depth ?? 0, lines });
      },
      signal,
    );
  }
}
