import { describe, expect, it } from 'vitest';
import { extractMovePlans, inspectModelMind } from './inspector.js';
import type { GenerationJournalV1 } from '../integration/generation-runner.js';
import type { AppliedMoveV1 } from '../storage/types.js';

describe('Model Mind inspector', () => {
  it('extracts plans, reasoning, tokens, latency, and move plans from archive data', () => {
    const moves: AppliedMoveV1[] = [{
      moveId: 'm1',
      from: 'e2',
      to: 'e4',
      promotion: null,
      san: 'e4',
      fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      eventId: 'ev-move-1',
    }];
    const journal: GenerationJournalV1 = {
      retainedEvents: [
        {
          eventId: 'ev-req-1',
          gameId: 'g1',
          sequence: 1,
          segmentId: 'seg-1',
          kind: 'model-request-sent',
          occurredAtMs: 1000,
          receiveState: 'complete',
          payload: { requestId: 'r1', modelId: 'gpt-5' },
          egressStatus: 'eligible',
          chunkIds: [],
        },
        {
          eventId: 'ev-term-1',
          gameId: 'g1',
          sequence: 2,
          segmentId: 'seg-1',
          kind: 'model-reply-terminal',
          occurredAtMs: 2450,
          receiveState: 'complete',
          payload: {
            requestId: 'r1',
            outcome: 'complete',
            details: {
              usage: {
                billedTokens: { input: 320, cachedInput: 100, output: 85 },
                estimate: { amount: 0.0012, currency: 'USD' },
              },
              protocolResult: { responseModel: 'gpt-5-2026' },
            },
          },
          egressStatus: 'eligible',
          chunkIds: [],
        },
      ],
      discardedEvents: [],
      retainedMessages: [
        {
          messageId: 'msg-1',
          segmentId: 'seg-1',
          lineId: 'line-1',
          role: 'assistant',
          content: JSON.stringify({
            kind: 'model-thinking',
            side: 'white',
            fen: moves[0]!.fenBefore,
            move: 'e2e4',
            plan: 'Control the center and prepare Nf3.',
            reasoning: 'Opening with e4 opens lines for bishop and queen.',
          }),
          eventIds: ['ev-term-1'],
          disposition: 'retained',
        },
      ],
      discardedMessages: [],
    };

    const { entries, summary } = inspectModelMind(journal, moves);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      ply: 1,
      moveSan: 'e4',
      model: 'gpt-5-2026',
      plan: 'Control the center and prepare Nf3.',
      reasoning: 'Opening with e4 opens lines for bishop and queen.',
      inputTokens: 320,
      cachedTokens: 100,
      outputTokens: 85,
      latencyMs: 1450,
    });
    expect(summary.totalInputTokens).toBe(320);
    expect(summary.totalOutputTokens).toBe(85);
    expect(summary.averageLatencyMs).toBe(1450);

    const plans = extractMovePlans(journal, moves);
    expect(plans.get(1)).toBe('Control the center and prepare Nf3.');
  });
});
