import { describe, expect, it } from 'vitest';
import { captureReplay } from './replay.js';
import { recapCheckpoint } from '../../tests/support/recap.js';
import { computeReviewMetrics } from './metrics.js';
import type { GameReview } from './review.js';
import {
  annotationsToAutoShapes,
  buildAgentReviewPrompt,
  buildOfflineReviewBrief,
  buildReviewPayload,
  reviewClientSteps,
} from './agent-session.js';

function fixtureReview(): GameReview {
  const replay = captureReplay(recapCheckpoint(['f3', 'e5', 'g4', 'Qh4#']), { white: 'Alice', black: 'Bob' });
  return {
    replay,
    engineId: 'stockfish-lite',
    moves: [
      {
        ...replay.moves[0]!,
        ply: 1, grade: 'mistake', loss: 0.14, playedScore: { kind: 'cp', value: -60 },
        bestMove: 'e2e4', bestSan: 'e4', depth: 16, explanation: 'Weakens the kingside.',
        bestLine: ['e2e4', 'e7e5'],
      },
      {
        ...replay.moves[1]!,
        ply: 2, grade: 'best', loss: 0, playedScore: { kind: 'cp', value: 60 },
        bestMove: 'e7e5', bestSan: 'e5', depth: 16, explanation: 'Takes the center.',
      },
      {
        ...replay.moves[2]!,
        ply: 3, grade: 'blunder', loss: 0.55, playedScore: { kind: 'mate', value: -1 },
        bestMove: 'e2e4', bestSan: 'e4', depth: 16, explanation: 'Allows immediate checkmate.',
      },
      {
        ...replay.moves[3]!,
        ply: 4, grade: 'best', loss: 0, playedScore: { kind: 'mate', value: 1 },
        bestMove: 'd8h4', bestSan: 'Qh4#', depth: 19, explanation: 'Checkmate!',
      },
    ],
  };
}

describe('collaborative agent review session helpers', () => {
  it('builds a structured payload with metrics, moves, and initial question', () => {
    const review = fixtureReview();
    const metrics = computeReviewMetrics(review);
    const payload = buildReviewPayload(review, metrics, {
      orientation: 'white',
      opening: 'Barnes Opening',
      engineName: 'Stockfish 19 Lite',
      focusTopic: 'My blunders & misses',
      initialNote: 'Why was g4 fatal?',
      initialPly: 3,
    });
    expect(payload.opening).toBe('Barnes Opening');
    expect(payload.initialPly).toBe(3);
    expect(payload.initialNote).toBe('Why was g4 fatal?');
    expect((payload.moves as unknown[]).length).toBe(4);
    expect((payload.white as { name: string }).name).toBe('Alice');
  });

  it('generates client-specific MCP setup steps containing the private review_token', () => {
    const endpoint = 'https://chess.example/v1/mcp';
    const token = 'rev_secret123';
    for (const client of ['claude-code', 'codex', 'claude-ai', 'chatgpt', 'mcp'] as const) {
      const steps = reviewClientSteps(client, endpoint, token, { focusTopic: 'Full walkthrough', initialNote: 'Check my endgame' });
      expect(steps).toHaveLength(2);
      expect(steps[0]!.copyValue).toContain(endpoint);
      expect(steps[1]!.copyValue).toContain(token);
      expect(steps[1]!.copyValue).toContain('join_review');
      expect(steps[1]!.copyValue).toContain('focus_move');
      expect(steps[1]!.copyValue).toContain('wait_for_player');
      expect(steps[1]!.copyValue).toContain('Check my endgame');
    }
    const prompt = buildAgentReviewPrompt(endpoint, token, { focusTopic: 'Opening ideas' });
    expect(prompt).toContain('Opening ideas');
  });

  it('converts agent arrows and highlights to ChessBoard autoShapes', () => {
    const shapes = annotationsToAutoShapes(
      [{ from: 'd8', to: 'h4', color: 'red' }],
      [{ square: 'e1', color: 'yellow' }],
    );
    expect(shapes).toEqual([
      { orig: 'd8', dest: 'h4', brush: 'red' },
      { orig: 'e1', brush: 'yellow' },
    ]);
  });

  it('builds a clean offline markdown brief with key moments and PGN', () => {
    const review = fixtureReview();
    const metrics = computeReviewMetrics(review);
    const brief = buildOfflineReviewBrief(review, metrics, 'Barnes Opening', 'Full walkthrough', 'Explain move 2');
    expect(brief).toContain('Alice vs Bob');
    expect(brief).toContain('2.g4');
    expect(brief).toContain('Blunder');
    expect(brief).toContain('Explain move 2');
    expect(brief).toContain('1. f3 e5 2. g4 Qh4#');
  });
});
