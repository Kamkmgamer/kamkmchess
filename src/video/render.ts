import interTight from '@fontsource-variable/inter-tight/files/inter-tight-latin-wght-normal.woff2?url';
import { parsePosition } from '../rules/index.js';
import type { PieceOnSquare } from '../rules/index.js';
import { resolveThemeGradeColors, type ResolvedGradeColors } from '../review/grade-theme.js';
import { GRADE_LABELS } from '../review/grades.js';
import type { MoveGrade } from '../review/grades.js';
import type { GameReview, ReviewedMove } from '../review/review.js';
import { BROWSER_ENGINES } from '../engines/browser.js';
import { formatEvaluation, whiteEvaluationPercent } from '../engines/uci-score.js';
import type { EvaluationScore } from '../engines/uci-score.js';
import { finalWinner, RECAP_BEATS, resultCaption } from '../recap/timeline.js';
import type { RecapScene, RecapTimeline } from '../recap/timeline.js';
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
  readonly gradeColors?: ResolvedGradeColors;
  readonly aspect?: RecapAspect;
  readonly movePlans?: ReadonlyMap<number, string> | null;
}

const W = VIDEO_WIDTH, H = VIDEO_HEIGHT;
const FONT_FAMILY = 'Recap Inter Tight';
const FONT = `"${FONT_FAMILY}", "Segoe UI", system-ui, sans-serif`;
const BG = '#19171c', PANEL = '#232126', PLOT = '#3a3640', TEXT = '#f2f1f3', DIM = '#a7a2ae', FAINT = '#6f6a77', GOLD = '#e9d9a6';
// Layout: the board fills the width, a player card above and below it, the move and the evaluation graph under them.
const BX = 52, BY = 188, SQ = 77, BS = SQ * 8, EBX = 22, EBW = 16, PX = 40, PW = 640;
const CARD_H = 52, TOP_CARD = 128, BOTTOM_CARD = BY + BS + 8, MOVE_Y = 878, MOVE_H = 104, GRAPH_Y = 996, GRAPH_H = 132;

type Grade = MoveGrade | 'checkmate';
const GLYPHS: Partial<Record<Grade, string>> = {
  brilliant: '!!', great: '!', tricky: '!?', excellent: '✓', book: 'B', inaccuracy: '?!',
  mistake: '?', miss: '×', blunder: '??', checkmate: '#', unreviewed: '?',
};
const NOTABLE = new Set<Grade>(['brilliant', 'great', 'tricky', 'inaccuracy', 'mistake', 'miss', 'blunder', 'checkmate']);
const VALUES: Record<PieceOnSquare['type'], number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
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

let fontLoad: Promise<void> | null = null;
/** The video carries the site's own typeface, so a recap looks the same from every device. */
function loadFont(): Promise<void> {
  fontLoad ??= (async () => {
    if (typeof FontFace === 'undefined') return;
    const face = new FontFace(FONT_FAMILY, `url(${interTight}) format('woff2')`, { weight: '100 900' });
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('font timeout')), 8000));
    try { document.fonts.add(await Promise.race([face.load(), timeout])); } catch { fontLoad = null; /* System fonts still draw the video. */ }
  })();
  return fontLoad;
}

export async function prepareRenderAssets(timeline: RecapTimeline, boardStyle: BoardStyle, pieceStyle: PieceStyle, signal: AbortSignal): Promise<RenderAssets> {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all([loadFont(), ...(['w', 'b'] as const).flatMap(color => (['k', 'q', 'r', 'b', 'n', 'p'] as const).map(async type => {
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
  }))]);
  await document.fonts.ready;
  if (signal.aborted) throw new DOMException('Video stopped.', 'AbortError');
  const positions = new Map<string, readonly PieceOnSquare[]>();
  for (const fen of [timeline.review.replay.startingFen, ...timeline.review.moves.flatMap(move => [move.fenBefore, move.fenAfter])]) {
    if (!positions.has(fen)) positions.set(fen, parsePosition(fen).pieces);
  }
  const credits = CREDIT[pieceStyle];
  return { images, positions, boardStyle, credits, visibleCredits: pieceStyle === 'firi' || pieceStyle === 'kaneo' ? credits : [] };
}

/** The played move is already on the board, so a winning mate count has advanced by one. */
export function frameEvaluation(move: Pick<ReviewedMove, 'side' | 'playedScore'>): EvaluationScore {
  const raw = move.playedScore.value;
  if (move.playedScore.kind === 'cp') return { kind: 'cp', value: raw * (move.side === 'white' ? 1 : -1) };
  const remaining = raw > 0 ? raw - 1 : raw;
  return { kind: 'mate', value: remaining * (move.side === 'white' ? 1 : -1),
    winner: (raw > 0) === (move.side === 'white') ? 'white' : 'black' };
}

/** Lichess's published accuracy curve, applied to the review's loss in expected score. */
export function moveAccuracy(loss: number | null): number | null {
  if (loss === null) return null;
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss * 100) - 3.1669));
}

const moveNumber = (move: Pick<ReviewedMove, 'label' | 'side'>) => `${move.label.split('.')[0]}${move.side === 'white' ? '.' : '…'}`;
const gradeOf = (move: ReviewedMove): Grade => move.san.endsWith('#') ? 'checkmate' : move.grade;
/** The result in the players' own names: "Stockfish wins by checkmate". */
function winnerLine(review: GameReview): string {
  const winner = finalWinner(review);
  return winner === null || winner === 'draw' ? resultCaption(review) : resultCaption(review).replace(/^(White|Black)/, review.replay.players[winner]);
}

/** The thumbnail's line: the move that threw away a level game when there is one, otherwise how the game ended. */
export function recapHeadline(review: GameReview): string {
  const winner = finalWinner(review);
  const reason = review.replay.result.kind === 'final' ? review.replay.result.reason : null;
  if (winner === 'white' || winner === 'black') {
    const blunder = review.moves.find(move => move.side !== winner && move.grade === 'blunder');
    if (blunder) {
      const previous = review.moves[blunder.ply - 2];
      const before = previous ? whiteEvaluationPercent(frameEvaluation(previous)) : 50;
      if (before >= 40 && before <= 60) return `Even until ${moveNumber(blunder)}${blunder.san}??`;
    }
  }
  if (reason === 'checkmate' && review.moves.length) return `Checkmate on move ${Math.ceil(review.moves.length / 2)}`;
  return winnerLine(review);
}

interface Chapter { readonly from: number; readonly at: number; readonly title: string; readonly meta: string }
interface Frames {
  readonly beat: number;
  readonly scenes: readonly RecapScene[];
  readonly glide: readonly number[];
  readonly ending: RecapScene;
  readonly landAt: ReadonlyMap<number, number>;
  /** Indexed by ply, 0 being the starting position. */
  readonly wp: readonly number[];
  readonly evals: readonly string[];
  readonly accuracy: readonly (number | null)[];
  readonly material: readonly number[];
  readonly captured: readonly (PieceOnSquare | null)[];
  readonly check: readonly (string | null)[];
  readonly chapters: readonly Chapter[];
  readonly headline: string;
  readonly kings: { readonly w: string | null; readonly b: string | null };
  readonly glows: readonly (readonly [number, Grade, number])[];
  readonly mate: number | null;
  readonly matedColor: 'w' | 'b' | null;
  readonly whiteFirst: boolean;
  readonly counts: Readonly<Record<'white' | 'black', Readonly<Partial<Record<MoveGrade, number>>>>>;
  readonly rows: readonly MoveGrade[];
}
const cache = new WeakMap<RecapTimeline, Frames>();

function phaseOf(pieces: readonly PieceOnSquare[], ply: number): number {
  const material = pieces.reduce((sum, piece) => sum + (piece.type === 'p' ? 0 : VALUES[piece.type]), 0);
  const queens = pieces.some(piece => piece.type === 'q');
  if (material <= 20 || (!queens && material <= 32)) return 2;
  return ply <= 20 && material >= 54 ? 0 : 1;
}

function plural(count: number, one: string, many: string): string { return `${count} ${count === 1 ? one : many}`; }

function framesFor(timeline: RecapTimeline, assets: RenderAssets): Frames {
  const known = cache.get(timeline);
  if (known) return known;
  const review = timeline.review, moves = review.moves;
  const pieces = (fen: string) => assets.positions.get(fen) ?? parsePosition(fen).pieces;
  const scenes = timeline.scenes.filter(scene => scene.kind === 'move');
  const glide = scenes.map((scene, index) => {
    const move = scene.move!;
    const wanted = scene.key ? 0.6 : move.grade === 'inaccuracy' || move.capture || move.san.includes('+') ? 0.42 : 0.3;
    return scene.jump ? Math.min(wanted, 0.4) : Math.min(wanted, 0.75 * (scene.land - (index ? scenes[index - 1]!.land : 0)));
  });
  // A recap that starts mid-game opens on the score the move before it left.
  const opening = timeline.before ? frameEvaluation(timeline.before) : null;
  const wp = [opening ? whiteEvaluationPercent(opening) : 50], evals = [opening ? formatEvaluation(opening).replace('-', '−') : '0.0'], accuracy: (number | null)[] = [null], material = [0], captured: (PieceOnSquare | null)[] = [null], check: (string | null)[] = [null];
  const startPieces = pieces(review.replay.startingFen);
  const balance = (list: readonly PieceOnSquare[]) => list.reduce((sum, piece) => sum + VALUES[piece.type] * (piece.color === 'w' ? 1 : -1), 0);
  material[0] = balance(startPieces);
  const phases: number[] = [phaseOf(startPieces, 0)];
  const counts = { white: {} as Partial<Record<MoveGrade, number>>, black: {} as Partial<Record<MoveGrade, number>> };
  for (const move of moves) {
    const before = pieces(move.fenBefore), after = pieces(move.fenAfter);
    const score = frameEvaluation(move);
    wp.push(whiteEvaluationPercent(score));
    evals.push(move.san.endsWith('#') ? move.side === 'white' ? '1–0' : '0–1' : formatEvaluation(score).replace('-', '−'));
    accuracy.push(moveAccuracy(move.loss));
    material.push(balance(after));
    const mover = move.side === 'white' ? 'w' : 'b';
    captured.push(before.find(piece => piece.color !== mover && !after.some(next => next.square === piece.square && next.color === piece.color && next.type === piece.type)) ?? null);
    check.push(move.san.includes('+') || move.san.includes('#') ? after.find(piece => piece.type === 'k' && piece.color !== mover)?.square ?? null : null);
    // Phases only move forward, so the header never steps back to the opening.
    phases.push(Math.max(phases.at(-1)!, phaseOf(after, move.ply)));
    counts[move.side][move.grade] = (counts[move.side][move.grade] ?? 0) + 1;
  }
  const landAt = new Map(scenes.map(scene => [scene.move!.ply, scene.land]));
  const chapters: Chapter[] = [];
  for (let ply = 1; ply <= moves.length; ply++) {
    if (chapters.length && phases[ply] === phases[ply - 1]) continue;
    let end = ply; while (end < moves.length && phases[end + 1] === phases[ply]) end++;
    const span = moves.slice(ply - 1, end);
    const tally = (grade: MoveGrade) => span.filter(move => move.grade === grade).length;
    const notes = [[tally('blunder'), 'blunder', 'blunders'], [tally('mistake'), 'mistake', 'mistakes'], [tally('inaccuracy'), 'inaccuracy', 'inaccuracies'], [tally('great'), 'great move', 'great moves']] as const;
    const facts = notes.filter(([count]) => count > 0).map(([count, one, many]) => plural(count, one, many));
    const a = Math.ceil(ply / 2), b = Math.ceil(end / 2);
    const first = scenes.find(scene => scene.move!.ply >= ply);
    chapters.push({ from: ply, at: chapters.length && first ? first.land : 0, title: ['Opening', 'Middlegame', 'Endgame'][phases[ply]!]!,
      meta: [a === b ? `Move ${a}` : `Moves ${a}–${b}`, ...facts].join(' · ') });
  }
  if (!chapters.length) chapters.push({ from: 0, at: 0, title: resultCaption(review), meta: 'No moves were played' });
  const glows: [number, Grade, number][] = [];
  for (const scene of scenes) {
    const move = scene.move!, grade = gradeOf(move);
    if (move.san.includes('=')) glows.push([scene.land, 'checkmate', 0.9]);
    else if (scene.key && NOTABLE.has(grade)) glows.push([scene.land, grade, grade === 'blunder' ? 1 : 0.75]);
    else if (grade === 'inaccuracy') glows.push([scene.land, grade, 0.42]);
  }
  const final = moves.at(-1);
  const mated = final?.san.endsWith('#') ? (final.side === 'white' ? 'b' : 'w') : null;
  const rows = (Object.keys(GRADE_LABELS) as MoveGrade[]).filter(grade => counts.white[grade] || counts.black[grade]);
  const frames: Frames = { beat: 60 / timeline.bpm, scenes, glide, ending: timeline.scenes.at(-1)!, landAt, wp, evals, accuracy, material, captured, check, chapters,
    headline: recapHeadline(review), kings: { w: startPieces.find(piece => piece.type === 'k' && piece.color === 'w')?.square ?? null,
      b: startPieces.find(piece => piece.type === 'k' && piece.color === 'b')?.square ?? null },
    glows, mate: mated && final ? landAt.get(final.ply) ?? null : null, matedColor: mated, whiteFirst: review.replay.startingFen.split(' ')[1] !== 'b', counts, rows };
  cache.set(timeline, frames);
  return frames;
}

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (x: number) => { const k = clamp(x); return k * k * (3 - 2 * k); };
const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 3;
const back = (x: number) => { const k = clamp(x) - 1; return 1 + 2.9 * k ** 3 + 1.9 * k ** 2; };

function roundRect(context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  context.beginPath(); context.moveTo(x + radius, y);
  context.arcTo(x + w, y, x + w, y + h, radius); context.arcTo(x + w, y + h, x, y + h, radius);
  context.arcTo(x, y + h, x, y, radius); context.arcTo(x, y, x + w, y, radius); context.closePath();
}
function font(context: CanvasRenderingContext2D, size: number, weight = 500): void { context.font = `${weight} ${size}px ${FONT}`; }
function fitText(context: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, size: number, weight = 500, min = 12): number {
  let px = size; font(context, px, weight);
  while (context.measureText(text).width > width && px > min) { px -= 1; font(context, px, weight); }
  if (context.measureText(text).width <= width) context.fillText(text, x, y);
  else {
    let clipped = text;
    while (clipped.length && context.measureText(clipped + '…').width > width) clipped = clipped.slice(0, -1);
    context.fillText(clipped + '…', x, y);
  }
  return Math.min(width, context.measureText(text).width);
}
/** Breaks a headline into at most two lines, shrinking it until it fits. */
function headlineLines(context: CanvasRenderingContext2D, text: string, width: number, size: number): { lines: string[]; size: number } {
  for (let px = size; px >= 24; px -= 2) {
    font(context, px, 800);
    const words = text.split(' '), lines: string[] = [];
    for (const word of words) {
      const line = lines.length ? `${lines.at(-1)} ${word}` : word;
      if (lines.length && context.measureText(line).width <= width) lines[lines.length - 1] = line; else lines.push(word);
    }
    if (lines.length <= 2 && lines.every(line => context.measureText(line).width <= width)) return { lines, size: px };
  }
  return { lines: [text], size: 24 };
}

function drawIcon(context: CanvasRenderingContext2D, ink: string, grade: Grade, cx: number, cy: number, r: number): void {
  context.fillStyle = ink; context.strokeStyle = ink;
  if (grade === 'best') {
    context.beginPath();
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + i * Math.PI / 5, radius = i % 2 ? r * 0.27 : r * 0.62;
      context.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }
    context.closePath(); context.fill();
  } else if (grade === 'good' || grade === 'forced') {
    context.lineWidth = r * 0.22; context.lineCap = 'round'; context.lineJoin = 'round';
    context.beginPath(); context.moveTo(cx - r * 0.42, cy + r * 0.02); context.lineTo(cx - r * 0.1, cy + r * 0.34); context.lineTo(cx + r * 0.44, cy - r * 0.3); context.stroke();
  } else {
    const glyph = GLYPHS[grade];
    if (!glyph) return;
    context.save(); font(context, Math.round(r * (glyph.length > 1 ? 0.95 : 1.15)), 800);
    context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(glyph, cx, cy + r * 0.06);
    context.restore();
  }
}
function drawBadge(context: CanvasRenderingContext2D, colors: ResolvedGradeColors, grade: Grade | null, cx: number, cy: number, r: number): void {
  if (r <= 0) return;
  context.save();
  context.shadowColor = 'rgba(0,0,0,0.45)'; context.shadowBlur = 8; context.shadowOffsetY = 2;
  context.fillStyle = grade === 'checkmate' ? GOLD : grade ? colors.fill[grade] : '#45414b';
  context.beginPath(); context.arc(cx, cy, r, 0, Math.PI * 2); context.fill();
  context.restore();
  if (grade) drawIcon(context, grade === 'checkmate' ? BG : colors.ink[grade], grade, cx, cy, r);
}
function drawPiece(context: CanvasRenderingContext2D, images: ReadonlyMap<string, HTMLImageElement>, code: string, cx: number, cy: number, size: number, alpha = 1, rotation = 0): void {
  const image = images.get(code);
  if (!image || alpha <= 0) return;
  context.save(); context.globalAlpha *= alpha;
  // Pieces turn on their base, so a mated king tips over instead of spinning.
  context.translate(cx, cy + size * 0.42); context.rotate(rotation);
  context.drawImage(image, -size / 2, -size * 0.92, size, size);
  context.restore();
}

/** Seeking, preview, and export use exactly the same chess frame renderer, a pure function of time. */
export function renderFrame(canvas: HTMLCanvasElement, timeline: RecapTimeline, seconds: number,
  assets: RenderAssets, orientation: 'white' | 'black', options: RenderFrameOptions = {}): void {
  const colors = options.gradeColors ?? resolveThemeGradeColors();
  const fills = { ...colors.fill, checkmate: GOLD };
  const dims = RECAP_ASPECTS[options.aspect ?? 'vertical'];
  const wide = dims.width >= dims.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot draw the video.');
  const f = framesFor(timeline, assets);
  const review = timeline.review, players = review.replay.players, total = review.moves.length;
  const t = clamp(seconds, 0, timeline.duration);
  const palette = BOARD_STYLES[assets.boardStyle];
  const engine = BROWSER_ENGINES[review.engineId].name;
  const flip = orientation === 'black';
  const squareXY = (key: string): [number, number] => {
    const file = key.charCodeAt(0) - 97, rank = Number(key[1]) - 1;
    return [BX + (flip ? 7 - file : file) * SQ, BY + (flip ? rank : 7 - rank) * SQ];
  };
  const center = (key: string): [number, number] => { const [x, y] = squareXY(key); return [x + SQ / 2, y + SQ / 2]; };
  const squareColor = (key: string) => (key.charCodeAt(0) - 97 + Number(key[1]) - 1) % 2 ? palette.light : palette.dark;
  const kingDistance = (file: number, rank: number) => Math.min(...[f.kings.w, f.kings.b].filter((key): key is string => key !== null)
    .map(key => Math.hypot(file - (key.charCodeAt(0) - 97), rank - (Number(key[1]) - 1))), 8);

  // The intro: thumbnail words leave, the two king tiles fly to their squares, the board grows out from them.
  const FLY0 = 1.55, FLY1 = 2.75;
  const kThumb = 1 - smooth((t - FLY0) / 0.5);
  const kFly = smooth((t - FLY0) / (FLY1 - FLY0));
  const building = t < 3.5;
  const panelIn = (i: number) => smooth((t - (2.6 + i * 0.09)) / 0.5);
  // The ending: the board steps back for a summary, then an end card.
  const E0 = f.ending.start, END = E0 + RECAP_BEATS.endCard * f.beat;
  const kOut = smooth((t - E0) / 0.3), kSum = smooth((t - E0 - 0.25) / 0.45);
  const kEndOut = smooth((t - END) / 0.3), kEnd = smooth((t - END - 0.25) / 0.5);

  // Where the game is: the last move that has landed, the move in flight, and a skip's lead-in.
  let index = -1;
  while (index + 1 < f.scenes.length && f.scenes[index + 1]!.land <= t) index++;
  const landed = index >= 0 ? f.scenes[index]! : null;
  const upcoming = f.scenes[index + 1] ?? null;
  const glide = upcoming ? f.glide[index + 1]! : 0;
  const flying = upcoming && t >= upcoming.land - glide ? upcoming : null;
  const leading = upcoming?.jump && t >= upcoming.start ? upcoming : null;
  const u = flying ? clamp((t - (flying.land - glide)) / glide) : 0;
  const last = leading ? null : landed;
  const since = last ? t - last.land : 99;
  const shownPly = leading ? leading.move!.ply - 1 : landed ? landed.move!.ply : 0;
  const baseFen = flying ? flying.move!.fenBefore : leading ? leading.move!.fenBefore : landed ? landed.move!.fenAfter : review.replay.startingFen;
  const over = shownPly === total && total > 0;
  const nextFlight = upcoming ? upcoming.jump ? upcoming.start : upcoming.land - glide : Infinity;

  context.save();
  context.scale(canvas.width / dims.width, canvas.height / dims.height);
  context.textAlign = 'left'; context.textBaseline = 'alphabetic';
  context.fillStyle = BG; context.fillRect(0, 0, dims.width, dims.height);

  // The wide formats place the information beside the board. Keep the king
  // tiles and the cover centered until the board slides into its final column.
  const boardScale = wide ? Math.min(dims.height / 900, dims.width / 1280) : 1;
  const boardWidth = W * boardScale;
  const boardTransform = () => {
    if (!wide) return;
    context.translate((dims.width - boardWidth) * (1 - kFly) / 2, dims.height / 2);
    context.scale(boardScale, boardScale);
    context.translate(0, -lerp(620, 454, kFly));
  };
  context.save();
  boardTransform();
  const haze = context.createRadialGradient(W / 2, 520, 60, W / 2, 520, 720);
  haze.addColorStop(0, 'rgba(60,54,70,0.42)'); haze.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = haze; context.fillRect(0, 0, W, H);

  // ---- the board: punches on the moves that decide the game and steps back for the summary
  context.save();
  const shrink = wide ? 1 : lerp(1, 0.58, kSum);
  context.translate(W / 2, BY); context.scale(shrink, shrink); context.translate(-W / 2, -BY);
  let punch = 0, shake = 0;
  for (const scene of f.scenes) {
    if (!scene.key) continue;
    const d = t - scene.land;
    if (d > -0.03 && d < 1.2) punch = Math.max(punch, smooth((d + 0.03) / 0.07) * Math.exp(-Math.max(0, d) / 0.22));
    if (scene.move!.grade === 'blunder' && d >= 0 && d < 0.5) shake = Math.sin(d * 95) * 5 * Math.exp(-d / 0.1);
  }
  const BCX = BX + BS / 2, BCY = BY + BS / 2;
  context.translate(BCX + shake, BCY); context.scale(1 + 0.035 * punch, 1 + 0.035 * punch); context.translate(-BCX, -BCY);
  const boardIn = smooth((t - 2.45) / 0.9);
  context.save(); context.globalAlpha = boardIn;
  context.shadowColor = 'rgba(0,0,0,0.55)'; context.shadowBlur = 40; context.shadowOffsetY = 14;
  context.fillStyle = BG; roundRect(context, BX, BY, BS, BS, 8); context.fill(); context.restore();
  // A glow around the board's edge in the grade's colour after the moves that matter; gold once it is mate.
  let glowA = 0, glowC = '#000';
  for (const [at, color, strength] of f.glows) {
    const d = t - at;
    if (d < -0.05 || d >= 2.4) continue;
    const a = strength * Math.exp(-Math.max(0, d) / 0.9) * smooth((d + 0.05) / 0.12);
    if (a > glowA) { glowA = a; glowC = fills[color]; }
  }
  if (f.mate !== null && t >= f.mate) { const a = 0.55 + 0.25 * Math.exp(-(t - f.mate) / 1.2); if (a > glowA) { glowA = a; glowC = GOLD; } }
  if (glowA > 0.01) {
    context.save(); context.globalAlpha = glowA; context.shadowColor = glowC; context.shadowBlur = 40;
    context.strokeStyle = glowC; context.lineWidth = 5; roundRect(context, BX - 3, BY - 3, BS + 6, BS + 6, 10); context.stroke();
    context.shadowBlur = 18; context.stroke(); context.restore();
  }

  context.save(); roundRect(context, BX, BY, BS, BS, 8); context.clip();
  for (let file = 0; file < 8; file++) for (let rank = 0; rank < 8; rank++) {
    const key = String.fromCharCode(97 + file) + (rank + 1);
    const king = key === f.kings.w || key === f.kings.b;
    if (king && t < FLY1) continue;
    const k = building && !king ? smooth((t - (2.5 + kingDistance(file, rank) * 0.07)) / 0.26) : 1;
    if (k <= 0) continue;
    const [x, y] = squareXY(key), s = SQ * (0.55 + 0.45 * k);
    context.globalAlpha = k; context.fillStyle = (file + rank) % 2 ? palette.light : palette.dark;
    context.fillRect(x + (SQ - s) / 2, y + (SQ - s) / 2, s, s);
  }
  context.globalAlpha = 1;
  const highlight = (scene: RecapScene | null, k: number) => {
    if (!scene || k <= 0) return;
    const move = scene.move!, grade = gradeOf(move), tinted = NOTABLE.has(grade) && grade !== 'checkmate';
    for (const key of [move.uci.slice(0, 2), move.uci.slice(2, 4)]) {
      const [x, y] = squareXY(key);
      context.globalAlpha = (tinted ? 0.5 : 1) * k; context.fillStyle = tinted ? fills[grade] : palette.lastMove; context.fillRect(x, y, SQ, SQ);
    }
    context.globalAlpha = 1;
  };
  const flightK = flying ? smooth(u) : 0;
  highlight(last, 1 - flightK); highlight(flying, flightK);
  const checked = last && !flying ? f.check[last.move!.ply] : null;
  if (checked) {
    const [x, y] = squareXY(checked), cx = x + SQ / 2, cy = y + SQ / 2;
    const red = context.createRadialGradient(cx, cy, 0, cx, cy, SQ * 0.72);
    red.addColorStop(0, 'rgba(255,0,0,0.9)'); red.addColorStop(0.25, 'rgba(231,0,0,0.8)'); red.addColorStop(0.89, 'rgba(169,0,0,0)');
    context.globalAlpha = smooth(since / 0.12); context.fillStyle = red; context.fillRect(x, y, SQ, SQ); context.globalAlpha = 1;
  }
  font(context, 13, 650); context.globalAlpha = boardIn;
  for (let i = 0; i < 8; i++) {
    context.fillStyle = i % 2 ? palette.light : palette.dark; context.textAlign = 'left'; context.textBaseline = 'top';
    context.fillText(String(flip ? i + 1 : 8 - i), BX + 5, BY + i * SQ + 4);
    context.fillStyle = i % 2 ? palette.dark : palette.light; context.textAlign = 'right'; context.textBaseline = 'bottom';
    context.fillText(String.fromCharCode(flip ? 104 - i : 97 + i), BX + i * SQ + SQ - 5, BY + BS - 3);
  }
  context.globalAlpha = 1; context.textAlign = 'left'; context.textBaseline = 'alphabetic';
  context.restore();

  // ---- pieces
  const base = assets.positions.get(baseFen) ?? [];
  const size = SQ * 0.94;
  const flight = flying ? (() => {
    const move = flying.move!, from = move.uci.slice(0, 2), to = move.uci.slice(2, 4);
    const piece = base.find(candidate => candidate.square === from);
    const castle = piece?.type === 'k' && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2;
    return { move, from, to, piece, rookFrom: castle ? `${to[0] === 'g' ? 'h' : 'a'}${from[1]}` : null, rookTo: castle ? `${to[0] === 'g' ? 'f' : 'd'}${from[1]}` : null };
  })() : null;
  const tip = f.mate !== null && t >= f.mate + 0.55 ? easeOut((t - f.mate - 0.55) / 0.5) : 0;
  for (const piece of base) {
    if (flight && (piece.square === flight.from || piece.square === flight.rookFrom)) continue;
    const [x, home] = center(piece.square);
    let y = home, alpha = 1, rotation = 0;
    if (building) {
      if (piece.type === 'k' && t < FLY1) continue;
      if (piece.type !== 'k') {
        const k = smooth((t - (2.7 + kingDistance(piece.square.charCodeAt(0) - 97, Number(piece.square[1]) - 1) * 0.07)) / 0.3);
        alpha = k; y -= 26 * (1 - k);
      }
    }
    if (tip > 0 && piece.type === 'k' && piece.color === f.matedColor) rotation = (x < BCX ? 1 : -1) * 1.35 * tip;
    drawPiece(context, assets.images, piece.color + piece.type, x, y, size, alpha, rotation);
  }
  // A captured piece stays until the attacker lands, then pops.
  const taken = last ? f.captured[last.move!.ply] : null;
  if (taken && since < 0.3) {
    const k = since / 0.3, [x, y] = center(taken.square);
    drawPiece(context, assets.images, taken.color + taken.type, x, y, size * (1 + 0.35 * easeOut(k)), (1 - k) * 0.85);
  }
  if (flight?.piece) {
    if (flight.rookFrom && flight.rookTo) {
      const rook = base.find(candidate => candidate.square === flight.rookFrom);
      const a = center(flight.rookFrom), b = center(flight.rookTo), k = easeOut(u);
      if (rook) drawPiece(context, assets.images, rook.color + rook.type, lerp(a[0], b[0], k), lerp(a[1], b[1], k), size);
    }
    const lift = flying!.key ? Math.sin(Math.PI * u) : flight.move.grade === 'inaccuracy' || flight.move.capture ? 0.55 * Math.sin(Math.PI * u) : 0;
    const a = center(flight.from), b = center(flight.to), e = smooth(u);
    const x = lerp(a[0], b[0], e), y = lerp(a[1], b[1], e);
    const promoted = u > 0.7 ? assets.positions.get(flight.move.fenAfter)?.find(candidate => candidate.square === flight.to) : undefined;
    if (lift > 0) {
      context.save(); context.globalAlpha = 0.3 * lift; context.fillStyle = '#000';
      context.beginPath(); context.ellipse(x, y + SQ * 0.36, SQ * 0.33 * (1 + 0.3 * lift), SQ * 0.1, 0, 0, Math.PI * 2); context.fill(); context.restore();
    }
    const piece = promoted ?? flight.piece;
    drawPiece(context, assets.images, piece.color + piece.type, x, y - SQ * 0.18 * lift, size * (1 + 0.14 * lift));
  }
  for (const scene of f.scenes) {
    const d = t - scene.land;
    if (!scene.move!.san.includes('=') || d < 0 || d >= 0.9) continue;
    const k = d / 0.9, [x, y] = center(scene.move!.uci.slice(2, 4));
    context.save(); context.globalAlpha = 1 - k; context.strokeStyle = '#f2d27a'; context.lineWidth = 5 * (1 - k) + 1;
    context.beginPath(); context.arc(x, y, 20 + 80 * easeOut(k), 0, Math.PI * 2); context.stroke(); context.restore();
  }
  // After a mistake, Stockfish's move as a green arrow.
  if (last && (last.move!.grade === 'mistake' || last.move!.grade === 'blunder') && last.move!.bestMove !== last.move!.uci && last.move!.bestMove.length >= 4) {
    const a0 = last.land + 0.3, k = easeOut((t - a0) / 0.4);
    const alpha = smooth((t - a0) / 0.15) * (1 - smooth((t - nextFlight + 0.1) / 0.18)) * (1 - kOut);
    if (k > 0 && alpha > 0) {
      const [x0, y0] = center(last.move!.bestMove.slice(0, 2)), [x1, y1] = center(last.move!.bestMove.slice(2, 4));
      const angle = Math.atan2(y1 - y0, x1 - x0), length = (Math.hypot(x1 - x0, y1 - y0) - 16) * k;
      const w = 8, hw = 19, hl = 26, s = 18;
      context.save(); context.globalAlpha = alpha * 0.86; context.translate(x0, y0); context.rotate(angle); context.fillStyle = '#8fd06a';
      context.beginPath(); context.moveTo(s, -w); context.lineTo(length - hl, -w); context.lineTo(length - hl, -hw); context.lineTo(length, 0);
      context.lineTo(length - hl, hw); context.lineTo(length - hl, w); context.lineTo(s, w); context.closePath(); context.fill(); context.restore();
    }
  }
  if (last && NOTABLE.has(gradeOf(last.move!))) {
    const [x, y] = squareXY(last.move!.uci.slice(2, 4));
    context.save(); context.globalAlpha = flying ? 1 - smooth((t - (flying.land - glide)) / 0.1) : 1;
    drawBadge(context, colors, gradeOf(last.move!), x + SQ - 11, y + 11, 15 * back(since / 0.28)); context.restore();
  }
  // A skip in the highlights: the board dims while it changes, and says how far it went.
  const skip = upcoming?.jump && t >= upcoming.start - 0.2 ? upcoming : null;
  if (skip) {
    const a = smooth((t - skip.start + 0.2) / 0.2) * (1 - smooth((t - (skip.land - glide - 0.25)) / 0.25));
    if (a > 0) {
      context.save(); context.globalAlpha = a; context.fillStyle = 'rgba(25,23,28,0.8)'; roundRect(context, BX, BY, BS, BS, 8); context.fill();
      context.textAlign = 'center'; context.fillStyle = TEXT; font(context, 30, 750); context.fillText('Later in the game', BCX, BCY - 4);
      context.fillStyle = DIM; font(context, 18, 500); context.fillText(`Move ${Math.ceil(skip.move!.ply / 2)}`, BCX, BCY + 26); context.restore();
    }
  }

  // ---- evaluation bar: White's share, the number at the end of the side that is ahead
  const wpNow = last ? lerp(f.wp[last.move!.ply - 1]!, f.wp[last.move!.ply]!, smooth(since / 0.45)) : f.wp[shownPly]!;
  const barIn = smooth((t - 2.9) / 0.6);
  if (barIn > 0) {
    const h = BS * barIn, y0 = BY + (BS - h) / 2, white = h * clamp(wpNow / 100);
    context.save(); roundRect(context, EBX, y0, EBW, h, 5); context.clip();
    context.fillStyle = '#403d45'; context.fillRect(EBX, y0, EBW, h);
    context.fillStyle = TEXT; context.fillRect(EBX, flip ? y0 : y0 + h - white, EBW, white);
    context.fillStyle = 'rgba(255,255,255,0.25)'; context.fillRect(EBX, y0 + h / 2 - 1, EBW, 2);
    context.restore();
    const label = f.evals[shownPly]!.replace(/^[+−-]/, '');
    const atTop = (wpNow >= 50) === flip;
    context.globalAlpha = barIn; font(context, label.length > 3 ? 9 : 10, 750); context.textAlign = 'center';
    context.fillStyle = wpNow >= 50 ? '#25232a' : TEXT; context.textBaseline = atTop ? 'top' : 'bottom';
    context.fillText(label, EBX + EBW / 2, atTop ? BY + 6 : BY + BS - 5);
    context.globalAlpha = 1; context.textAlign = 'left'; context.textBaseline = 'alphabetic';
  }
  context.restore();

  // ---- the intro's king tiles, flying from the thumbnail to their squares
  if (t < FLY1) {
    for (const side of ['w', 'b'] as const) {
      const target = f.kings[side];
      if (!target) continue;
      const [bx, by] = squareXY(target), s0 = 220, cx0 = side === 'w' ? 193 : 527, cy0 = 590;
      const s = lerp(s0, SQ, kFly), x = lerp(cx0 - s0 / 2, bx, kFly), y = lerp(cy0 - s0 / 2, by, kFly) + Math.sin(Math.PI * kFly) * (side === 'w' ? 30 : -30);
      context.save(); context.shadowColor = 'rgba(0,0,0,0.5)'; context.shadowBlur = 40 * (1 - kFly); context.shadowOffsetY = 12 * (1 - kFly);
      context.fillStyle = squareColor(target); roundRect(context, x, y, s, s, 14 * (1 - kFly)); context.fill(); context.restore();
      drawPiece(context, assets.images, `${side}k`, x + s / 2, y + s / 2, s * 0.94);
    }
  }

  // ---- the panel
  const pOut = 1 - kOut;
  let chapterIndex = 0;
  f.chapters.forEach((chapter, i) => { if (Math.max(shownPly, 1) >= chapter.from) chapterIndex = i; });
  const chapter = f.chapters[chapterIndex]!;
  const chapterK = chapterIndex ? smooth((t - chapter.at) / 0.35) : 1;
  context.textAlign = 'center';
  context.globalAlpha = panelIn(1) * chapterK * pOut; context.fillStyle = TEXT;
  fitText(context, chapter.title, W / 2, 70 + 14 * (1 - chapterK), PW, 32, 750);
  context.fillStyle = DIM; fitText(context, chapter.meta, W / 2, 100 + 14 * (1 - chapterK), PW, 16, 500);
  context.globalAlpha = kSum; context.fillStyle = TEXT;
  fitText(context, f.headline, W / 2, 70 + 14 * (1 - kSum), PW, 32, 750);
  context.fillStyle = DIM; fitText(context, `kamkm chess · ${Math.ceil(total / 2)} moves`, W / 2, 100 + 14 * (1 - kSum), PW, 16, 500);
  context.globalAlpha = 1; context.textAlign = 'left';

  const accuracyOf = (side: 'white' | 'black', upto: number) => {
    let sum = 0, count = 0;
    for (let ply = 1; ply <= upto; ply++) {
      const move = review.moves[ply - 1]!, value = f.accuracy[ply];
      if (move.side === side && value !== null && value !== undefined) { sum += value; count++; }
    }
    return count ? sum / count : null;
  };
  const tile = (side: 'white' | 'black', x: number, y: number, s: number) => {
    context.fillStyle = side === 'white' ? palette.dark : palette.light; roundRect(context, x, y, s, s, 6); context.fill();
    drawPiece(context, assets.images, side === 'white' ? 'wk' : 'bk', x + s / 2, y + s / 2, s * 0.92);
  };
  const toMove = (shownPly % 2 === 0) === f.whiteFirst ? 'white' : 'black';
  const card = (side: 'white' | 'black', y: number, alpha: number, dx: number) => {
    if (alpha <= 0.002) return;
    context.save(); context.globalAlpha = alpha; context.translate(dx, 0);
    roundRect(context, PX, y, PW, CARD_H, 12); context.fillStyle = PANEL; context.fill();
    if (!over && toMove === side) { context.fillStyle = GOLD; roundRect(context, PX, y + 10, 4, CARD_H - 20, 2); context.fill(); }
    tile(side, PX + 12, y + 8, 36);
    context.fillStyle = TEXT;
    const nameWidth = fitText(context, players[side], PX + 60, y + 25, 330, 19, 650);
    const won = over && finalWinner(review) === side;
    context.fillStyle = won ? GOLD : DIM; font(context, 12, 500);
    context.fillText(`${side === 'white' ? 'White' : 'Black'}${won ? ' · Winner' : ''}`, PX + 60, y + 42);
    // Pieces this side has taken, and its lead in material.
    const opponent = side === 'white' ? 'b' : 'w';
    const takenPieces = f.captured.slice(1, shownPly + 1).filter((piece): piece is PieceOnSquare => piece !== null && piece.color === opponent)
      .map(piece => piece.type).sort((a, b) => 'qrbnp'.indexOf(a) - 'qrbnp'.indexOf(b));
    let cx = PX + 60 + nameWidth + 4;
    takenPieces.forEach((type, i) => {
      // Pieces of one kind overlap; a new kind starts a little apart.
      cx += i && takenPieces[i - 1] === type ? 8 : 15;
      if (cx < PX + PW - 120) drawPiece(context, assets.images, opponent + type, cx, y + 17, 19);
    });
    const lead = (f.material[shownPly] ?? 0) * (side === 'white' ? 1 : -1);
    if (lead > 0) { context.fillStyle = DIM; font(context, 12, 600); context.fillText(`+${lead}`, Math.min(cx, PX + PW - 120) + 13, y + 24); }
    const value = accuracyOf(side, shownPly);
    context.textAlign = 'right'; context.fillStyle = TEXT; font(context, 22, 750);
    context.fillText(value === null ? '–' : value.toFixed(1), PX + PW - 14, y + 28);
    context.fillStyle = DIM; font(context, 11, 500); context.fillText('accuracy', PX + PW - 14, y + 43);
    context.textAlign = 'left'; context.restore();
  };
  const upper = flip ? 'white' : 'black', lower = flip ? 'black' : 'white';
  card(upper, TOP_CARD, panelIn(0), 30 * (1 - panelIn(0)));
  card(lower, BOTTOM_CARD, panelIn(5) * (wide ? 1 : pOut), 30 * (1 - panelIn(5)));
  context.restore();

  context.save();
  if (wide) {
    const panelWidth = dims.width - boardWidth;
    const scale = Math.min(panelWidth / W, dims.height / 760);
    context.translate(boardWidth + (panelWidth - W * scale) / 2, dims.height / 2);
    context.scale(scale, scale);
    context.translate(0, -906);
    context.save();
    context.globalAlpha = panelIn(3) * pOut;
    context.fillStyle = TEXT;
    fitText(context, f.headline, PX, 666, PW, 34, 750);
    context.fillStyle = DIM;
    fitText(context, `${players.white} vs ${players.black}`, PX, 706, PW, 22, 550);
    context.restore();
  }

  // The move card: the move just played, its grade and Stockfish's word on it.
  const moveA = panelIn(3) * pOut;
  if (moveA > 0.002) {
    context.save(); context.globalAlpha = moveA; context.translate(30 * (1 - panelIn(3)), wide ? -110 : 0);
    roundRect(context, PX, MOVE_Y, PW, MOVE_H, 14); context.fillStyle = PANEL; context.fill();
    const move = landed?.move ?? null, cardSince = landed ? t - landed.land : 99;
    if (move) {
      const grade = gradeOf(move);
      const strong = landed!.key || move.grade === 'inaccuracy';
      if (strong) {
        context.save(); roundRect(context, PX, MOVE_Y, PW, MOVE_H, 14); context.clip();
        const tint = context.createLinearGradient(PX, 0, PX + PW * 0.75, 0);
        tint.addColorStop(0, fills[grade]); tint.addColorStop(1, 'rgba(0,0,0,0)');
        context.globalAlpha = moveA * ((landed!.key ? 0.3 : 0.18) * Math.exp(-cardSince / 1.1) + 0.08); context.fillStyle = tint;
        context.fillRect(PX, MOVE_Y, PW, MOVE_H); context.restore();
      }
      const k = easeOut(cardSince / 0.22);
      context.globalAlpha = moveA * (0.35 + 0.65 * k); context.translate(0, 8 * (1 - k));
      drawBadge(context, colors, grade, PX + 36, MOVE_Y + 38, 19 * (1 - 0.4 * (1 - back(cardSince / 0.3))));
      font(context, 36, 750); context.fillStyle = DIM;
      const number = moveNumber(move);
      context.fillText(number, PX + 66, MOVE_Y + 50);
      const numberWidth = context.measureText(number).width;
      context.fillStyle = TEXT; fitText(context, move.san, PX + 66 + numberWidth, MOVE_Y + 50, 300, 36, 750);
      context.textAlign = 'right'; context.fillStyle = TEXT; font(context, 26, 750); context.fillText(f.evals[move.ply]!, PX + PW - 18, MOVE_Y + 44);
      context.fillStyle = DIM; font(context, 11, 500); context.fillText('Stockfish', PX + PW - 18, MOVE_Y + 60); context.textAlign = 'left';
      const word = grade === 'checkmate' ? 'Checkmate' : GRADE_LABELS[move.grade];
      const plan = options.movePlans?.get(move.ply + timeline.range.from)?.trim();
      const note = grade === 'checkmate' ? 'The game is over.' : plan ? `“${plan}”` : move.explanation;
      font(context, 18, 700); context.fillStyle = fills[grade]; context.fillText(word, PX + 22, MOVE_Y + 86);
      const wordWidth = context.measureText(`${word} · `).width;
      context.fillStyle = TEXT; fitText(context, `· ${note}`, PX + 22 + context.measureText(`${word} `).width, MOVE_Y + 86, PW - 44 - wordWidth, 18, 500);
    } else {
      drawBadge(context, colors, null, PX + 36, MOVE_Y + 38, 19);
      context.fillStyle = TEXT; font(context, 32, 750);
      fitText(context, timeline.range.from > 0 && review.moves[0] ? `Before ${review.moves[0].label}` : 'Starting position', PX + 66, MOVE_Y + 50, PW - 88, 32, 750);
      context.fillStyle = DIM; font(context, 18, 500); context.fillText(`${f.whiteFirst ? 'White' : 'Black'} to move`, PX + 22, MOVE_Y + 86);
    }
    context.restore();
  }

  // ---- the evaluation graph, drawn as the game goes; in the summary it sits under the grade table
  const rowHeight = Math.min(34, 252 / Math.max(1, f.rows.length));
  const rowsBottom = 752 + f.rows.length * rowHeight;
  const graphY = lerp(wide ? 910 : GRAPH_Y, rowsBottom + 16, kSum), graphH = lerp(wide ? 192 : GRAPH_H, 104, kSum);
  const graphA = panelIn(4) * (1 - kEndOut);
  if (graphA > 0.002) {
    const head = lerp(last ? last.move!.ply - 1 + smooth(since / 0.45) : shownPly, total, kSum);
    context.save(); context.globalAlpha = graphA;
    roundRect(context, PX, graphY, PW, graphH, 14); context.fillStyle = PANEL; context.fill();
    context.globalAlpha = graphA * (1 - kSum); context.fillStyle = DIM; font(context, 13, 500); context.fillText('Evaluation', PX + 20, graphY + 24);
    context.globalAlpha = graphA;
    const ix = PX + 20, iw = PW - 40, iy = graphY + lerp(36, 14, kSum), ih = graphY + graphH - 14 - iy;
    context.save(); roundRect(context, ix, iy, iw, ih, 6); context.clip();
    context.fillStyle = PLOT; context.fillRect(ix, iy, iw, ih);
    if (total > 0) {
      const X = (ply: number) => ix + iw * ply / total, Y = (wp: number) => iy + ih * (1 - wp / 100);
      const reach = clamp(head, 0, total), whole = Math.floor(reach), part = reach - whole;
      context.beginPath(); context.moveTo(X(0), iy + ih); context.lineTo(X(0), Y(f.wp[0]!));
      for (let ply = 1; ply <= whole; ply++) context.lineTo(X(ply), Y(f.wp[ply]!));
      if (part > 0) context.lineTo(X(whole + part), Y(lerp(f.wp[whole]!, f.wp[whole + 1]!, part)));
      context.lineTo(X(reach), iy + ih); context.closePath(); context.fillStyle = '#ecebee'; context.fill();
      context.fillStyle = 'rgba(25,23,28,0.55)'; context.fillRect(X(reach), iy, iw - (X(reach) - ix), ih);
      context.fillStyle = 'rgba(140,134,150,0.5)'; context.fillRect(ix, Y(50) - 0.5, iw, 1);
      context.restore();
      for (let ply = 1; ply <= Math.min(total, Math.floor(reach + 1e-6)); ply++) {
        const grade = gradeOf(review.moves[ply - 1]!);
        if (!NOTABLE.has(grade) || grade === 'checkmate') continue;
        const at = f.landAt.get(ply), r = at === undefined ? 6 : 6 * back((t - at) / 0.3);
        if (r <= 0) continue;
        context.fillStyle = fills[grade]; context.strokeStyle = PANEL; context.lineWidth = 2.5;
        context.beginPath(); context.arc(X(ply), Y(f.wp[ply]!), r, 0, Math.PI * 2); context.fill(); context.stroke();
      }
      if (shownPly > 0 && shownPly < total && kSum < 1) { context.globalAlpha = graphA * (1 - kSum); context.fillStyle = '#cfbb86'; context.fillRect(X(reach) - 1, iy, 2, ih); }
    } else context.restore();
    context.restore();
  }

  // ---- footer: piece credits where the licence asks for them, and the site
  const footA = panelIn(6);
  if (footA > 0.002) {
    context.globalAlpha = footA; context.fillStyle = FAINT;
    assets.visibleCredits.forEach((credit, i) => fitText(context, credit, PX, 1166 + i * 18, PW, 12, 500));
    context.fillStyle = DIM; font(context, 14, 650); context.fillText('kamkm chess', PX, 1252);
    context.textAlign = 'right'; context.fillStyle = FAINT; font(context, 13, 500); context.fillText(`Reviewed by ${engine}`, PX + PW, 1252);
    context.textAlign = 'left'; context.globalAlpha = 1;
  }

  // ---- summary: the result, both accuracies and the moves by grade
  const sumA = kSum * (1 - kEndOut);
  if (sumA > 0.002) {
    context.save(); context.globalAlpha = sumA; context.translate(0, 20 * (1 - kSum));
    context.fillStyle = TEXT; fitText(context, winnerLine(review), PX, 594, PW, 30, 750);
    context.fillStyle = DIM; font(context, 15, 500); context.fillText(`${Math.ceil(total / 2)} moves · ${engine}`, PX, 620);
    for (const side of ['white', 'black'] as const) {
      const x = side === 'white' ? PX : PX + 328, won = finalWinner(review) === side;
      roundRect(context, x, 640, 312, 62, 12); context.fillStyle = PANEL; context.fill();
      if (won) { context.strokeStyle = GOLD; context.lineWidth = 2; roundRect(context, x + 1, 641, 310, 60, 11); context.stroke(); }
      tile(side, x + 14, 656, 30);
      context.fillStyle = DIM; fitText(context, players[side], x + 56, 664, 240, 12, 500);
      const value = accuracyOf(side, total);
      context.fillStyle = TEXT; font(context, 28, 750); context.fillText(value === null ? '–' : value.toFixed(1), x + 56, 692);
    }
    roundRect(context, PX, 716, PW, rowsBottom - 716 + 6, 12); context.fillStyle = PANEL; context.fill();
    tile('white', PX + 14, 723, 22); tile('black', PX + PW - 36, 723, 22);
    context.textAlign = 'center'; context.fillStyle = DIM; font(context, 13, 500); context.fillText('Moves by grade', W / 2, 739);
    const severe = (['blunder', 'mistake', 'inaccuracy'] as const).find(grade => (f.counts.white[grade] ?? 0) + (f.counts.black[grade] ?? 0) > 0);
    f.rows.forEach((grade, i) => {
      const y = 752 + i * rowHeight, k = smooth((t - E0 - 0.5 - i * Math.min(0.2, 1.4 / f.rows.length)) / 0.3);
      if (k <= 0) return;
      context.save(); context.globalAlpha = sumA * k; context.translate(18 * (1 - k), 0);
      if (grade === severe) {
        context.globalAlpha = sumA * k * 0.18 * smooth((t - E0 - 2.2) / 0.3); context.fillStyle = fills[grade];
        context.fillRect(PX, y, PW, rowHeight); context.globalAlpha = sumA * k;
      }
      context.translate(0, rowHeight / 2 - 17);
      const white = f.counts.white[grade] ?? 0, black = f.counts.black[grade] ?? 0;
      font(context, 18, 700); context.fillStyle = white ? TEXT : FAINT; context.fillText(String(white), PX + 25, y + 23);
      context.fillStyle = black ? TEXT : FAINT; context.fillText(String(black), PX + PW - 25, y + 23);
      font(context, 15, 600); const label = GRADE_LABELS[grade], width = context.measureText(label).width;
      drawBadge(context, colors, grade, W / 2 - width / 2 - 6, y + 17, 9);
      context.textAlign = 'left'; context.fillStyle = TEXT; font(context, 15, 600); context.fillText(label, W / 2 - width / 2 + 10, y + 22);
      context.textAlign = 'center'; context.restore();
    });
    context.restore(); context.textAlign = 'left';
  }

  // ---- end card
  if (kEnd > 0.002) {
    const winner = finalWinner(review);
    context.save(); context.globalAlpha = kEnd; context.translate(0, 24 * (1 - kEnd)); context.textAlign = 'center';
    context.fillStyle = TEXT; font(context, winner === null ? 64 : 88, 800);
    context.fillText(winner === null ? 'To be continued' : winner === 'draw' ? '½–½' : winner === 'white' ? '1–0' : '0–1', W / 2, 700);
    fitText(context, winnerLine(review), W / 2, 760, PW, 34, 750);
    context.fillStyle = DIM; font(context, 18, 500); context.fillText(`${Math.ceil(total / 2)} moves · reviewed by ${engine}`, W / 2, 796);
    context.fillStyle = TEXT; font(context, 20, 600); context.fillText('Made with kamkm chess', W / 2, 900);
    context.fillStyle = GOLD; font(context, 20, 700); context.fillText('chess.khalil.mageed.net', W / 2, 930);
    context.restore();
  }

  context.restore();
  boardTransform();
  // ---- thumbnail words (frame 0 is the cover)
  if (kThumb > 0.002) {
    context.save(); context.textAlign = 'center';
    context.globalAlpha = kThumb; context.fillStyle = TEXT;
    const { lines, size: headSize } = headlineLines(context, f.headline, 620, 58);
    font(context, headSize, 800);
    lines.forEach((line, i) => context.fillText(line, W / 2, 300 - (lines.length - 1) * headSize * 0.55 + i * headSize * 1.1 - 40 * (1 - kThumb)));
    context.fillStyle = DIM; font(context, 40 * (1 - 0.3 * (1 - kThumb)), 700); context.fillText('vs', W / 2, 604);
    for (const side of ['white', 'black'] as const) {
      const cx = side === 'white' ? 193 : 527, dx = (side === 'white' ? -30 : 30) * (1 - kThumb), dy = 30 * (1 - kThumb);
      context.fillStyle = TEXT; fitText(context, players[side], cx + dx, 750 + dy, 300, 28, 750);
      context.fillStyle = DIM; font(context, 16, 500); context.fillText(side === 'white' ? 'White' : 'Black', cx + dx, 778 + dy);
    }
    context.fillStyle = DIM; fitText(context, `kamkm chess · ${Math.ceil(total / 2)} moves · reviewed by ${engine}`, W / 2, 980 + 20 * (1 - kThumb), PW, 17, 500);
    context.restore();
  }
  context.restore();
}

export function recapCredits(assets: RenderAssets): string {
  return [...assets.credits, 'Procedural music by kamkm chess. No external recordings.',
    'Analysis: Stockfish 19, https://github.com/nmrugg/stockfish.js',
    'Created with https://github.com/Kamkmgamer/kamkmchess'].join('\n');
}
