import { parsePosition } from '../rules/index.js';
import type { PieceOnSquare } from '../rules/index.js';
import type { MoveGrade } from '../review/grades.js';
import { resolveThemeGradeColors } from '../review/grade-theme.js';
import type { ReviewedMove } from '../review/review.js';
import { BROWSER_ENGINES } from '../engines/browser.js';
import { formatEvaluation, whiteEvaluationPercent } from '../engines/uci-score.js';
import type { EvaluationScore } from '../engines/uci-score.js';
import { detectOpening, formatOpening } from '../openings/index.js';
import { computeReviewMetrics } from '../review/metrics.js';
import { sceneAt } from '../recap/timeline.js';
import type { RecapTimeline } from '../recap/timeline.js';
import { BOARD_STYLES } from '../ui/board-style.js';
import type { BoardStyle } from '../ui/board-style.js';
import { pieceImage } from '../ui/piece-image.js';
import type { PieceStyle } from '../ui/piece-style.js';

export const VIDEO_WIDTH = 720;
export const VIDEO_HEIGHT = 1280;
export const VIDEO_FPS = 30;

export type RecapAspect = 'vertical' | 'square' | 'landscape';

export interface RecapDimensions {
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

export const RECAP_ASPECTS: Readonly<Record<RecapAspect, RecapDimensions>> = Object.freeze({
  vertical: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT, label: 'Vertical (9:16)' },
  square: { width: 1080, height: 1080, label: 'Square (1:1)' },
  landscape: { width: 1280, height: 720, label: 'Landscape (16:9)' },
});

export interface RenderFrameOptions {
  readonly aspect?: RecapAspect;
  readonly movePlans?: ReadonlyMap<number, string> | null;
}

const INK = '#252b27';
const MUTED = '#5e665f';
const PAPER = '#f7f4ec';
const CANVAS_GRADE_SYMBOLS: Readonly<Record<MoveGrade, string>> = Object.freeze({
  brilliant: '!!',
  great: '!',
  tricky: '!?',
  best: '★',
  excellent: '✓',
  good: '✓',
  book: 'B',
  inaccuracy: '?!',
  mistake: '?',
  miss: '×',
  blunder: '??',
  forced: '→',
  unreviewed: '·',
});
const CREDIT: Record<PieceStyle, readonly string[]> = {
  merida: ['Merida by Armando Hernandez Marroquin', 'github.com/lichess-org/lila · GPL-2.0-or-later'],
  cburnett: ['Cburnett by Colin M. L. Burnett', 'github.com/lichess-org/lila · GPL-2.0-or-later'],
  firi: ['Firi by James Faure', 'github.com/jfaure/Firi-pieceset', 'creativecommons.org/licenses/by/4.0/'],
  kaneo: ['Kaneo by Kadagaden', 'github.com/Kadagaden/chess-pieces', 'creativecommons.org/licenses/by/4.0/', 'SVG dimensions adjusted for responsive display'],
  kamkm: ['Kamkm pieces by kamkm chess', 'github.com/Kamkmgamer/kamkmchess · GPL-3.0-or-later'],
};

export interface RenderAssets {
  readonly images: ReadonlyMap<string, HTMLImageElement>;
  readonly positions: ReadonlyMap<string, readonly PieceOnSquare[]>;
  readonly boardStyle: BoardStyle;
  readonly credits: readonly string[];
  readonly visibleCredits: readonly string[];
}

export async function prepareRenderAssets(timeline: RecapTimeline, boardStyle: BoardStyle, pieceStyle: PieceStyle, signal: AbortSignal): Promise<RenderAssets> {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all((['w', 'b'] as const).flatMap(color => (['k', 'q', 'r', 'b', 'n', 'p'] as const).map(async type => {
    if (signal.aborted) throw new DOMException('Video stopped.', 'AbortError');
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); img.onload = null; img.onerror = null; };
      const abort = () => { cleanup(); img.src = ''; reject(new DOMException('Video stopped.', 'AbortError')); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('The chess pieces could not load. Retry the video.')); }, 20_000);
      img.onload = () => { cleanup(); resolve(); };
      img.onerror = () => { cleanup(); reject(new Error('The chess pieces could not load. Retry the video.')); };
      signal.addEventListener('abort', abort, { once: true });
      img.src = pieceImage(color, type, pieceStyle);
    });
    images.set(color + type, img);
  })));
  await document.fonts.ready;
  if (signal.aborted) throw new DOMException('Video stopped.', 'AbortError');
  const positions = new Map<string, readonly PieceOnSquare[]>();
  for (const fen of [timeline.review.replay.startingFen, ...timeline.review.moves.flatMap(move => [move.fenBefore, move.fenAfter])]) {
    if (!positions.has(fen)) positions.set(fen, parsePosition(fen).pieces);
  }
  const credits = CREDIT[pieceStyle];
  return { images, positions, boardStyle, credits, visibleCredits: pieceStyle === 'firi' || pieceStyle === 'kaneo' ? credits : [] };
}

function fitText(context: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, size: number, weight = 500): void {
  let font = size;
  do { context.font = `${weight} ${font}px "Segoe UI", system-ui, sans-serif`; font -= 1; } while (context.measureText(text).width > width && font > 15);
  if (context.measureText(text).width <= width) context.fillText(text, x, y);
  else {
    let clipped = text;
    while (clipped.length && context.measureText(clipped + '…').width > width) clipped = clipped.slice(0, -1);
    context.fillText(clipped + '…', x, y);
  }
}

/** The played move is already on the board, so a winning mate count has advanced by one. */
export function frameEvaluation(move: Pick<ReviewedMove, 'side' | 'playedScore'>): EvaluationScore {
  const raw = move.playedScore.value;
  if (move.playedScore.kind === 'cp') return { kind: 'cp', value: raw * (move.side === 'white' ? 1 : -1) };
  const remaining = raw > 0 ? raw - 1 : raw;
  return { kind: 'mate', value: remaining * (move.side === 'white' ? 1 : -1),
    winner: (raw > 0) === (move.side === 'white') ? 'white' : 'black' };
}

/** Seeking, preview, and export use exactly the same chess frame renderer. */
export function renderFrame(canvas: HTMLCanvasElement, timeline: RecapTimeline, seconds: number,
  assets: RenderAssets, orientation: 'white' | 'black', options: RenderFrameOptions = {}): void {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot draw the video.');
  const aspect: RecapAspect = options.aspect ?? 'vertical';
  const dims = RECAP_ASPECTS[aspect];
  const scene = sceneAt(timeline, seconds);
  const time = Math.max(0, seconds - scene.start);
  const move = scene.move;
  const jumping = scene.jump && time < 0.6;
  const amount = scene.kind === 'move' ? Math.min(1, Math.max(0, (time - (scene.jump ? 0.6 : 0)) / 0.35)) : 1;
  const eased = 1 - (1 - amount) ** 3;
  const palette = BOARD_STYLES[assets.boardStyle];
  const opening = formatOpening(detectOpening(timeline.review.replay.moves, timeline.review.replay.startingFen));
  const metrics = scene.kind === 'ending' ? computeReviewMetrics(timeline.review) : null;
  const planQuote = scene.kind === 'move' && move && options.movePlans ? options.movePlans.get(move.ply) ?? null : null;
  const gradeColors = resolveThemeGradeColors();

  const isLandscape = aspect === 'landscape';
  const isSquare = aspect === 'square';
  const boardSize = isLandscape ? 560 : isSquare ? 640 : 608;
  const boardX = isLandscape ? 60 : isSquare ? 60 : 48;
  const boardY = isLandscape ? 80 : isSquare ? 260 : 378;
  const square = boardSize / 8;
  const textX = isLandscape ? 660 : 48;
  const textW = isLandscape ? 560 : dims.width - 96;

  const squareXY = (key: string): [number, number] => {
    const file = key.charCodeAt(0) - 97, rank = Number(key[1]) - 1;
    return [boardX + (orientation === 'white' ? file : 7 - file) * square,
      boardY + (orientation === 'white' ? 7 - rank : rank) * square];
  };
  context.save();
  context.scale(canvas.width / dims.width, canvas.height / dims.height);
  context.fillStyle = PAPER; context.fillRect(0, 0, dims.width, dims.height);
  context.textAlign = 'left'; context.textBaseline = 'alphabetic'; context.fillStyle = INK;
  fitText(context, 'kamkm chess', textX, isLandscape ? 72 : 58, textW, 25, 650);
  context.fillStyle = MUTED;
  fitText(context, opening ? `${BROWSER_ENGINES[timeline.review.engineId].name} · ${opening}` : BROWSER_ENGINES[timeline.review.engineId].name, textX, isLandscape ? 104 : 91, textW, 18);
  context.fillStyle = INK;
  fitText(context, scene.kind === 'move' ? move!.label : scene.caption, textX, isLandscape ? 210 : isSquare ? 156 : 190, textW, scene.kind === 'move' ? (isSquare ? 52 : 64) : 44, 650);
  if (scene.kind === 'move' && move) {
    context.fillStyle = gradeColors.fill[move.grade];
    fitText(context, scene.caption, textX, isLandscape ? 258 : isSquare ? 196 : 237, textW, 28, 650);
    context.fillStyle = MUTED;
    fitText(context, move.explanation, textX, isLandscape ? 298 : isSquare ? 228 : 278, textW, 21);
    if (planQuote) {
      context.fillStyle = INK;
      fitText(context, `“${planQuote}”`, textX, isLandscape ? 356 : isSquare ? 968 : 316, textW, 19, 500);
    }
  } else if (scene.kind === 'intro') {
    context.fillStyle = MUTED;
    fitText(context, `${timeline.review.replay.players.white} vs ${timeline.review.replay.players.black}`, textX, isLandscape ? 260 : isSquare ? 198 : 243, textW, 25);
  } else {
    context.fillStyle = MUTED;
    const result = timeline.review.replay.result;
    fitText(context, result.winner === 'draw' ? '½ – ½' : result.winner === 'white' ? '1 – 0' : '0 – 1', textX, isLandscape ? 266 : isSquare ? 202 : 250, textW, 38, 600);
    if (metrics && (metrics.white.accuracy !== null || metrics.black.accuracy !== null)) {
      const acc = `Accuracy · W ${metrics.white.accuracy?.toFixed(0) ?? '—'}% · B ${metrics.black.accuracy?.toFixed(0) ?? '—'}%`;
      fitText(context, acc, textX, isLandscape ? 314 : isSquare ? 236 : 292, textW, 20, 500);
    }
  }
  const upper = orientation === 'white' ? 'black' : 'white';
  const lower = upper === 'black' ? 'white' : 'black';
  context.fillStyle = INK;
  fitText(context, timeline.review.replay.players[upper], boardX, boardY - 24, boardSize, 24, 600);
  fitText(context, timeline.review.replay.players[lower], boardX, boardY + boardSize + 44, boardSize, 24, 600);
  for (let row = 0; row < 8; row++) for (let file = 0; file < 8; file++) {
    context.fillStyle = (row + file) % 2 ? palette.dark : palette.light;
    context.fillRect(boardX + file * square, boardY + row * square, square, square);
  }
  const from = move?.uci.slice(0, 2), to = move?.uci.slice(2, 4);
  if (move && scene.kind === 'move') for (const key of [from!, to!]) {
    context.fillStyle = palette.lastMove;
    context.fillRect(...squareXY(key), square, square);
  }
  const before = move ? assets.positions.get(move.fenBefore) ?? [] : [];
  const after = assets.positions.get(scene.fen) ?? [];
  const movingPiece = before.find(piece => piece.square === from);
  const castle = movingPiece?.type === 'k' && from && to && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2;
  const rookFrom = castle ? `${to![0] === 'g' ? 'h' : 'a'}${from![1]}` : null;
  const rookTo = castle ? `${to![0] === 'g' ? 'f' : 'd'}${from![1]}` : null;
  const drawPiece = (piece: PieceOnSquare, x: number, y: number, alpha = 1) => {
    const image = assets.images.get(piece.color + piece.type);
    if (!image) return;
    context.globalAlpha = alpha;
    context.drawImage(image, x + 3, y + 3, square - 6, square - 6);
    context.globalAlpha = 1;
  };
  const animate = scene.kind === 'move' && amount < 1;
  if (animate) {
    for (const piece of before) {
      if (piece.square === from || piece.square === rookFrom) continue;
      const remains = after.some(next => next.square === piece.square && next.color === piece.color && next.type === piece.type);
      drawPiece(piece, ...squareXY(piece.square), remains ? 1 : 1 - eased);
    }
    for (const [origin, target] of [[from, to], [rookFrom, rookTo]]) {
      if (!origin || !target) continue;
      let piece = before.find(piece => piece.square === origin);
      if (!piece) continue;
      if (amount > 0.7) piece = after.find(piece => piece.square === target) ?? piece;
      const a = squareXY(origin), b = squareXY(target);
      drawPiece(piece, a[0] + (b[0] - a[0]) * eased, a[1] + (b[1] - a[1]) * eased);
    }
  } else for (const piece of after) drawPiece(piece, ...squareXY(piece.square));
  if (scene.kind === 'move' && move && time > 0.65 && ['brilliant', 'great', 'tricky', 'mistake', 'miss', 'blunder'].includes(move.grade)) {
    const a = squareXY(from!), b = squareXY(to!);
    const x1 = a[0] + square / 2, y1 = a[1] + square / 2;
    const x2 = b[0] + square / 2, y2 = b[1] + square / 2;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const arrowColor = gradeColors.fill[move.grade];
    context.save(); context.globalAlpha = 0.78; context.strokeStyle = arrowColor; context.fillStyle = arrowColor;
    context.lineWidth = 8; context.lineCap = 'round';
    context.beginPath(); context.moveTo(x1, y1); context.lineTo(x2 - Math.cos(angle) * 16, y2 - Math.sin(angle) * 16); context.stroke();
    context.beginPath(); context.moveTo(x2, y2);
    context.lineTo(x2 - 26 * Math.cos(angle - 0.45), y2 - 26 * Math.sin(angle - 0.45));
    context.lineTo(x2 - 26 * Math.cos(angle + 0.45), y2 - 26 * Math.sin(angle + 0.45)); context.closePath(); context.fill(); context.restore();
  }
  // Theme-adaptive verdict badge on the destination square.
  if (scene.kind === 'move' && move && ['brilliant', 'great', 'tricky', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(move.grade) && time > 0.7) {
    const [x, y] = squareXY(to!);
    context.save();
    context.fillStyle = gradeColors.fill[move.grade];
    context.strokeStyle = PAPER;
    context.lineWidth = 2.5;
    context.beginPath(); context.arc(x + square - 10, y + 10, 16, 0, Math.PI * 2); context.fill(); context.stroke();
    context.fillStyle = gradeColors.ink[move.grade]; context.font = 'bold 17px "Segoe UI", system-ui, sans-serif'; context.textAlign = 'center';
    context.fillText(CANVAS_GRADE_SYMBOLS[move.grade], x + square - 10, y + 16);
    context.restore();
  }
  context.fillStyle = MUTED; context.font = '16px "Segoe UI", sans-serif';
  for (let i = 0; i < 8; i++) {
    context.fillText('abcdefgh'[orientation === 'white' ? i : 7 - i]!, boardX + i * square + square / 2 - 4, boardY + boardSize + 19);
  }
  let fraction = 0.5;
  let evaluation = '';
  if (move) {
    const score = frameEvaluation(move);
    fraction = whiteEvaluationPercent(score) / 100; evaluation = formatEvaluation(score);
  }
  const evalX = boardX + boardSize + 16;
  context.fillStyle = INK; context.fillRect(evalX, boardY, 8, boardSize);
  context.fillStyle = '#fff'; context.fillRect(evalX, orientation === 'white' ? boardY + boardSize * (1 - fraction) : boardY, 8, boardSize * fraction);
  const progressY = isLandscape ? 600 : isSquare ? 1004 : 1135;
  const metaY = progressY - 29;
  const barX = isLandscape ? textX : 48;
  const barW = isLandscape ? textW : dims.width - 96;
  context.fillStyle = MUTED;
  fitText(context, evaluation, barX, metaY, 300, 22);
  context.textAlign = 'right'; fitText(context, `${move?.ply ?? 0}/${timeline.review.moves.length}`, barX + barW, metaY, 200, 22); context.textAlign = 'left';
  context.fillStyle = '#d7d9d0'; context.fillRect(barX, progressY, barW, 3);
  context.fillStyle = '#567753'; context.fillRect(barX, progressY, barW * Math.min(1, Math.max(0, seconds / timeline.duration)), 3);
  context.fillStyle = MUTED;
  assets.visibleCredits.forEach((credit, index) => fitText(context, credit, barX, progressY + 34 + index * 22, barW, 15));
  if (jumping) {
    context.fillStyle = PAPER; context.globalAlpha = 1 - Math.min(1, time / 0.6); context.fillRect(boardX - 10, boardY - 5, boardSize + 40, boardSize + 10); context.globalAlpha = 1;
    context.fillStyle = MUTED; fitText(context, 'Later in the game', textX, isLandscape ? 410 : isSquare ? 248 : 312, textW, 20);
  }
  context.restore();
}

export function recapCredits(assets: RenderAssets): string {
  return [...assets.credits, 'Procedural music by kamkm chess. No external recordings.',
    'Analysis: Stockfish 19, https://github.com/nmrugg/stockfish.js',
    'Created with https://github.com/Kamkmgamer/kamkmchess'].join('\n');
}
