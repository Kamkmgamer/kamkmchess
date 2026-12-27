import { formatEvaluation } from '../engines/uci-score.js';
import { MCP_SERVER_NAME } from '../agents/connect.js';
import type { AgentClient } from '../agents/connect.js';
import { exportReplayPgn } from '../pgn/index.js';
import { publicConfig } from '../public-config.js';
import type { BoardAutoShape } from '../ui/ChessBoard.js';
import { GRADE_LABELS } from './grades.js';
import type { MoveGrade } from './grades.js';
import type { SideAccuracy } from './metrics.js';
import type { GameReview, ReviewedMove } from './review.js';

export interface ReviewMetricsSummary {
  readonly white: SideAccuracy;
  readonly black: SideAccuracy;
}

export type ReviewBrush = 'green' | 'red' | 'yellow' | 'blue';
export type ReviewCommentTag = 'insight' | 'praise' | 'warning' | 'plan' | 'question' | 'summary';

export interface ReviewArrow {
  readonly from: string;
  readonly to: string;
  readonly color: ReviewBrush;
}

export interface ReviewHighlight {
  readonly square: string;
  readonly color: ReviewBrush;
}

export interface ReviewComment {
  readonly id: string;
  readonly author: 'coach' | 'player';
  readonly authorName: string;
  readonly ply: number;
  readonly tag?: ReviewCommentTag;
  readonly text: string;
  readonly suggestedLine?: string;
  readonly arrows?: readonly ReviewArrow[];
  readonly highlights?: readonly ReviewHighlight[];
  readonly createdAt: string;
}

export interface ReviewAnnotations {
  readonly ply: number;
  readonly arrows?: readonly ReviewArrow[];
  readonly highlights?: readonly ReviewHighlight[];
}

export interface ReviewSessionState {
  readonly sessionId: string;
  readonly status: 'waiting' | 'active' | 'ended';
  readonly revision: number;
  readonly coachConnected: boolean;
  readonly coachName?: string;
  readonly focusPly: number;
  readonly focusBy: 'player' | 'coach';
  readonly playerPly: number;
  readonly coachPly: number;
  readonly annotations?: ReviewAnnotations | null;
  readonly comments: readonly ReviewComment[];
  readonly summary?: string;
  readonly takeaways?: readonly string[];
  readonly focusTopic?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export interface CreatedReviewSession {
  readonly sessionId: string;
  readonly agentToken: string;
  readonly playerToken: string;
  readonly apiOrigin: string;
  readonly mcpEndpoint: string;
  readonly state: ReviewSessionState;
}

export interface ReviewSetupStep {
  readonly stepNumber: number;
  readonly title: string;
  readonly copyLabel: string;
  readonly copyValue: string;
  readonly preview?: string;
}

export const REVIEW_FOCUS_TOPICS = [
  'Full game',
  'Mistakes',
  'Opening',
  'Endgame',
] as const;

export type ReviewFocusTopic = (typeof REVIEW_FOCUS_TOPICS)[number];

export const LOCAL_REVIEW_MCP_ORIGIN = 'http://127.0.0.1:8787';

export function normalizeOrigin(input: string): string {
  return input.trim().replace(/\/+$/, '');
}

export function defaultReviewApiOrigin(): string {
  if (publicConfig.apiBaseUrl) return normalizeOrigin(publicConfig.apiBaseUrl);
  if (typeof window !== 'undefined' && window.location.origin) {
    return normalizeOrigin(window.location.origin);
  }
  return LOCAL_REVIEW_MCP_ORIGIN;
}

export function reviewMcpEndpoint(apiOrigin: string): string {
  return `${normalizeOrigin(apiOrigin)}/v1/mcp`;
}

function evalLabelForMove(move: ReviewedMove): string {
  const sign = move.side === 'white' ? 1 : -1;
  if (move.playedScore.kind === 'cp') {
    return formatEvaluation({ kind: 'cp', value: move.playedScore.value * sign });
  }
  const winner: 'white' | 'black' = (move.playedScore.value > 0) === (move.side === 'white') ? 'white' : 'black';
  return formatEvaluation({ kind: 'mate', value: move.playedScore.value * sign, winner });
}

function resultSummary(review: GameReview): string {
  const res = review.replay.result;
  if (res.kind === 'unfinished') return 'In progress';
  if (res.winner === 'draw') return `½-½ · ${res.reason}`;
  return `${res.winner === 'white' ? '1-0' : '0-1'} · ${res.reason}`;
}

export interface BuildReviewPayloadOptions {
  readonly orientation: 'white' | 'black';
  readonly opening: string;
  readonly engineName: string;
  readonly focusTopic: string;
  readonly initialNote: string;
  readonly initialPly: number;
}

export function buildReviewPayload(
  review: GameReview,
  metrics: ReviewMetricsSummary,
  options: BuildReviewPayloadOptions,
): Record<string, unknown> {
  return {
    gameId: review.replay.gameId,
    startingFen: review.replay.startingFen,
    orientation: options.orientation,
    opening: options.opening,
    resultLabel: resultSummary(review),
    engineName: options.engineName,
    focusTopic: options.focusTopic,
    initialNote: options.initialNote.trim(),
    initialPly: options.initialPly,
    white: {
      name: review.replay.players.white,
      accuracy: metrics.white.accuracy,
      gameRating: metrics.white.gameRating,
      counts: metrics.white.counts,
    },
    black: {
      name: review.replay.players.black,
      accuracy: metrics.black.accuracy,
      gameRating: metrics.black.gameRating,
      counts: metrics.black.counts,
    },
    moves: review.moves.map(move => ({
      ply: move.ply,
      side: move.side,
      san: move.san,
      uci: move.uci,
      label: move.label,
      fenBefore: move.fenBefore,
      fenAfter: move.fenAfter,
      grade: move.grade,
      evalText: evalLabelForMove(move),
      bestMove: move.bestMove,
      bestSan: move.bestSan,
      depth: move.depth,
      explanation: move.explanation,
      bestLine: move.bestLine?.slice(0, 8),
      playedLine: move.playedLine?.slice(0, 8),
    })),
  };
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as { error?: string };
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
  } catch { /* Non-JSON response */ }
  return fallback;
}

export async function createReviewSession(
  apiOrigin: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CreatedReviewSession> {
  const origin = normalizeOrigin(apiOrigin);
  const response = await fetch(`${origin}/v1/mcp/reviews`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 404 || response.status === 405) {
      throw new Error('The live review MCP server is not running on this address.');
    }
    throw new Error(await readErrorMessage(response, 'Could not start live review session.'));
  }
  const body = await response.json() as {
    sessionId: string;
    agentToken: string;
    playerToken: string;
    state: ReviewSessionState;
  };
  return {
    sessionId: body.sessionId,
    agentToken: body.agentToken,
    playerToken: body.playerToken,
    apiOrigin: origin,
    mcpEndpoint: reviewMcpEndpoint(origin),
    state: body.state,
  };
}

export async function pollReviewSession(
  apiOrigin: string,
  sessionId: string,
  sinceRevision: number,
  waitSeconds = 12,
  signal?: AbortSignal,
): Promise<ReviewSessionState> {
  const origin = normalizeOrigin(apiOrigin);
  const params = new URLSearchParams();
  if (sinceRevision > 0) params.set('since', String(sinceRevision));
  if (waitSeconds > 0) params.set('wait', String(waitSeconds));
  const response = await fetch(`${origin}/v1/mcp/reviews/${encodeURIComponent(sessionId)}?${params.toString()}`, {
    method: 'GET',
    credentials: 'omit',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Review session is no longer active.'));
  }
  return await response.json() as ReviewSessionState;
}

export async function sendPlayerReviewMessage(
  apiOrigin: string,
  sessionId: string,
  playerToken: string,
  text: string,
  ply: number,
  signal?: AbortSignal,
): Promise<ReviewSessionState> {
  const origin = normalizeOrigin(apiOrigin);
  const response = await fetch(`${origin}/v1/mcp/reviews/${encodeURIComponent(sessionId)}/messages`, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      'X-Review-Token': playerToken,
    },
    body: JSON.stringify({ text, ply }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not send message to coach.'));
  }
  return await response.json() as ReviewSessionState;
}

export async function syncPlayerReviewFocus(
  apiOrigin: string,
  sessionId: string,
  playerToken: string,
  ply: number,
  signal?: AbortSignal,
): Promise<ReviewSessionState> {
  const origin = normalizeOrigin(apiOrigin);
  const response = await fetch(`${origin}/v1/mcp/reviews/${encodeURIComponent(sessionId)}/focus`, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      'X-Review-Token': playerToken,
    },
    body: JSON.stringify({ ply }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not sync board position.'));
  }
  return await response.json() as ReviewSessionState;
}

export async function closeReviewSession(
  apiOrigin: string,
  sessionId: string,
  playerToken: string,
): Promise<void> {
  const origin = normalizeOrigin(apiOrigin);
  await fetch(`${origin}/v1/mcp/reviews/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    credentials: 'omit',
    headers: { 'X-Review-Token': playerToken },
  }).catch(() => undefined);
}

/** Build the copy-ready coaching prompt for an agent to drive the live review over MCP. */
export function buildAgentReviewPrompt(
  mcpEndpoint: string,
  agentToken: string,
  options: { readonly focusTopic: string; readonly initialNote?: string },
): string {
  const parts = [
    `Coach me live through my chess game using the ${MCP_SERVER_NAME} MCP server (${mcpEndpoint}).`,
    `Call join_review with review_token "${agentToken}" and coach_name set to your agent/model name.`,
    `Focus: ${options.focusTopic}.`,
  ];
  if (options.initialNote?.trim()) {
    parts.push(`My question: "${options.initialNote.trim()}"`);
  }
  parts.push(
    'Walk me through the most instructive moments one at a time using focus_move (with colored arrows/highlights on the board and concise comments) and comment_review. Call wait_for_player between moments so I can ask questions or inspect moves live. Finish with end_review takeaways when we wrap up.',
  );
  return parts.join(' ');
}

export function reviewClientSteps(
  client: AgentClient,
  mcpEndpoint: string,
  agentToken: string,
  options: { readonly focusTopic: string; readonly initialNote?: string },
): readonly ReviewSetupStep[] {
  const prompt = buildAgentReviewPrompt(mcpEndpoint, agentToken, options);
  switch (client) {
    case 'claude-code': {
      const cmd = `claude mcp add --transport http ${MCP_SERVER_NAME} ${mcpEndpoint}`;
      return [
        { stepNumber: 1, title: 'Add server (once)', copyLabel: 'Copy command', copyValue: cmd, preview: cmd },
        { stepNumber: 2, title: 'Paste prompt into Claude Code', copyLabel: 'Copy prompt', copyValue: prompt },
      ];
    }
    case 'codex': {
      const cmd = `codex mcp add ${MCP_SERVER_NAME} --url ${mcpEndpoint}`;
      return [
        { stepNumber: 1, title: 'Add server (once)', copyLabel: 'Copy command', copyValue: cmd, preview: cmd },
        { stepNumber: 2, title: 'Paste prompt into Codex', copyLabel: 'Copy prompt', copyValue: prompt },
      ];
    }
    case 'claude-ai':
      return [
        { stepNumber: 1, title: 'Add custom connector URL', copyLabel: 'Copy URL', copyValue: mcpEndpoint, preview: mcpEndpoint },
        { stepNumber: 2, title: 'Paste prompt in chat', copyLabel: 'Copy prompt', copyValue: prompt },
      ];
    case 'chatgpt':
      return [
        { stepNumber: 1, title: 'Add no-auth MCP connector URL', copyLabel: 'Copy URL', copyValue: mcpEndpoint, preview: mcpEndpoint },
        { stepNumber: 2, title: 'Paste prompt in chat', copyLabel: 'Copy prompt', copyValue: prompt },
      ];
    case 'mcp': {
      const config = JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { url: mcpEndpoint } } }, null, 2);
      return [
        { stepNumber: 1, title: 'Add to .cursor/mcp.json', copyLabel: 'Copy config', copyValue: config, preview: config },
        { stepNumber: 2, title: 'Send prompt to your agent', copyLabel: 'Copy prompt', copyValue: prompt },
      ];
    }
  }
}

/** Convert agent arrows & square highlights into ChessBoard autoShapes. */
export function annotationsToAutoShapes(
  arrows?: readonly ReviewArrow[] | null,
  highlights?: readonly ReviewHighlight[] | null,
): readonly BoardAutoShape[] {
  const shapes: BoardAutoShape[] = [];
  if (arrows) {
    for (const arrow of arrows) {
      shapes.push({ orig: arrow.from, dest: arrow.to, brush: arrow.color });
    }
  }
  if (highlights) {
    for (const mark of highlights) {
      shapes.push({ orig: mark.square, brush: mark.color });
    }
  }
  return shapes;
}

const KEY_BRIEF_GRADES = new Set<MoveGrade>(['brilliant', 'great', 'tricky', 'blunder', 'miss', 'mistake', 'inaccuracy']);

/** Build a rich offline review brief so players can still share with an agent without a running MCP server. */
export function buildOfflineReviewBrief(
  review: GameReview,
  metrics: ReviewMetricsSummary,
  opening: string,
  focusTopic: string,
  initialNote?: string,
): string {
  const lines: string[] = [
    `# Chess Game Review — ${review.replay.players.white} vs ${review.replay.players.black}`,
    opening ? `Opening: ${opening}` : '',
    `Result: ${resultSummary(review)}`,
    `White accuracy: ${metrics.white.accuracy?.toFixed(1) ?? '—'}% (Est. ${metrics.white.gameRating ?? '—'}) · Black accuracy: ${metrics.black.accuracy?.toFixed(1) ?? '—'}% (Est. ${metrics.black.gameRating ?? '—'})`,
    `Requested focus: ${focusTopic}`,
    initialNote?.trim() ? `Player question: ${initialNote.trim()}` : '',
    '',
    '## Key Moments',
  ].filter(Boolean);

  const keyMoves = review.moves.filter(m => KEY_BRIEF_GRADES.has(m.grade));
  if (keyMoves.length === 0) {
    lines.push('- Clean game with no major inaccuracies or blunders.');
  } else {
    for (const mv of keyMoves.slice(0, 16)) {
      lines.push(`- **${mv.label}** [${GRADE_LABELS[mv.grade]}] (${evalLabelForMove(mv)}) — ${mv.explanation}${mv.bestSan && mv.bestSan !== mv.san ? ` Best: ${mv.bestSan}.` : ''}`);
    }
  }
  lines.push('', '## PGN', exportReplayPgn(review.replay));
  return lines.join('\n');
}
