import type { GenerationJournalV1 } from '../integration/generation-runner.js';
import type { AppliedMoveV1, ArchiveEventV1 } from '../storage/types.js';
import type { UsageAccountingV1 } from './usage.js';

export interface ModelMindEntry {
  readonly id: string;
  readonly ply: number | null;
  readonly side: 'white' | 'black' | null;
  readonly moveSan: string | null;
  readonly moveUci: string | null;
  readonly model: string | null;
  readonly plan: string | null;
  readonly reasoning: string | null;
  readonly outcome: string | null;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number | null;
  readonly latencyMs: number | null;
  readonly discarded: boolean;
}

export interface ModelMindSummary {
  readonly turns: number;
  readonly totalInputTokens: number;
  readonly totalCachedTokens: number;
  readonly totalOutputTokens: number;
  readonly totalEstimatedCostUsd: number | null;
  readonly averageLatencyMs: number | null;
  readonly retries: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function tryJson(text: string): Record<string, unknown> | null {
  if (!/^\s*\{/.test(text)) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * Parse a GenerationJournalV1 and committed move list into structured per-turn
 * entries with model plans, reasoning traces, token counts, retries, and latency.
 */
export function inspectModelMind(
  journal: GenerationJournalV1 | null,
  moves: readonly AppliedMoveV1[],
): { readonly entries: readonly ModelMindEntry[]; readonly summary: ModelMindSummary } {
  if (!journal) {
    return {
      entries: [],
      summary: {
        turns: 0,
        totalInputTokens: 0,
        totalCachedTokens: 0,
        totalOutputTokens: 0,
        totalEstimatedCostUsd: null,
        averageLatencyMs: null,
        retries: 0,
      },
    };
  }

  const moveByFenAndUci = new Map<string, { ply: number; move: AppliedMoveV1 }>();
  const moveByEventId = new Map<string, { ply: number; move: AppliedMoveV1 }>();
  moves.forEach((move, index) => {
    const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
    moveByFenAndUci.set(`${move.fenBefore}|${uci}`, { ply: index + 1, move });
    moveByEventId.set(move.eventId, { ply: index + 1, move });
  });

  // Collect request/terminal timing & usage from archive events keyed by requestId.
  const requestStartByRequestId = new Map<string, { atMs: number; model: string | null }>();
  const terminalByEventId = new Map<string, {
    usage: UsageAccountingV1 | null;
    outcome: string | null;
    model: string | null;
    latencyMs: number | null;
  }>();

  const allEvents: readonly ArchiveEventV1[] = [...journal.retainedEvents, ...journal.discardedEvents];
  let retries = 0;

  for (const event of allEvents) {
    const payload = asRecord(event.payload);
    if (!payload) continue;
    const reqId = typeof payload.requestId === 'string' ? payload.requestId : null;
    if (event.kind === 'model-request-sent' && reqId) {
      requestStartByRequestId.set(reqId, {
        atMs: event.occurredAtMs,
        model: typeof payload.modelId === 'string' ? payload.modelId : null,
      });
    } else if (event.kind === 'model-reply-terminal') {
      const details = asRecord(payload.details);
      const usage = asRecord(details?.usage) as UsageAccountingV1 | null;
      const protocolResult = asRecord(details?.protocolResult);
      const started = reqId ? requestStartByRequestId.get(reqId) : undefined;
      const latencyMs = started && event.occurredAtMs >= started.atMs
        ? event.occurredAtMs - started.atMs
        : null;
      const model = (typeof protocolResult?.responseModel === 'string' ? protocolResult.responseModel : null)
        ?? started?.model
        ?? null;
      const outcome = typeof payload.outcome === 'string' ? payload.outcome : null;
      if (outcome && outcome !== 'complete') retries += 1;
      terminalByEventId.set(event.eventId, { usage, outcome, model, latencyMs });
    } else if (event.kind === 'model-move-rejected' || event.kind === 'model-format-rejected') {
      retries += 1;
    }
  }

  const entries: ModelMindEntry[] = [];
  const processMessages = (messages: GenerationJournalV1['retainedMessages'], discarded: boolean) => {
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      const parsed = tryJson(message.content);
      if (parsed?.kind !== 'model-thinking') continue;

      const fen = typeof parsed.fen === 'string' ? parsed.fen : null;
      const moveUci = typeof parsed.move === 'string' ? parsed.move : null;
      const side = parsed.side === 'white' || parsed.side === 'black' ? parsed.side : null;
      const plan = typeof parsed.plan === 'string' && parsed.plan.trim() ? parsed.plan.trim() : null;
      const reasoning = typeof parsed.reasoning === 'string' && parsed.reasoning.trim() ? parsed.reasoning.trim() : null;

      let matched = fen && moveUci ? moveByFenAndUci.get(`${fen}|${moveUci}`) : undefined;
      let terminal: ReturnType<typeof terminalByEventId.get> | undefined;
      for (const eventId of message.eventIds) {
        if (!terminal) terminal = terminalByEventId.get(eventId);
        if (!matched) matched = moveByEventId.get(eventId);
      }

      const billed = terminal?.usage?.billedTokens ?? null;
      const inputTokens = billed?.input ?? 0;
      const cachedTokens = billed?.cachedInput ?? 0;
      const outputTokens = billed?.output ?? 0;
      const est = terminal?.usage?.measuredCharge?.amount ?? terminal?.usage?.estimate?.amount ?? null;

      entries.push(Object.freeze({
        id: message.messageId,
        ply: matched?.ply ?? null,
        side,
        moveSan: matched?.move.san ?? null,
        moveUci,
        model: terminal?.model ?? null,
        plan,
        reasoning,
        outcome: terminal?.outcome ?? 'complete',
        inputTokens,
        cachedTokens,
        outputTokens,
        estimatedCostUsd: typeof est === 'number' && Number.isFinite(est) ? est : null,
        latencyMs: terminal?.latencyMs ?? null,
        discarded,
      }));
    }
  };

  processMessages(journal.retainedMessages, false);
  processMessages(journal.discardedMessages, true);

  let totalInputTokens = 0;
  let totalCachedTokens = 0;
  let totalOutputTokens = 0;
  let totalCost = 0;
  let hasCost = false;
  let latencySum = 0;
  let latencyCount = 0;

  for (const entry of entries) {
    if (entry.discarded) continue;
    totalInputTokens += entry.inputTokens;
    totalCachedTokens += entry.cachedTokens;
    totalOutputTokens += entry.outputTokens;
    if (entry.estimatedCostUsd !== null) {
      totalCost += entry.estimatedCostUsd;
      hasCost = true;
    }
    if (entry.latencyMs !== null) {
      latencySum += entry.latencyMs;
      latencyCount += 1;
    }
  }

  return {
    entries: Object.freeze(entries),
    summary: Object.freeze({
      turns: entries.filter(e => !e.discarded).length,
      totalInputTokens,
      totalCachedTokens,
      totalOutputTokens,
      totalEstimatedCostUsd: hasCost ? totalCost : null,
      averageLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
      retries,
    }),
  };
}

/** Extract a 1-indexed ply -> short model plan map for Video Recap captions and PGN annotations. */
export function extractMovePlans(
  journal: GenerationJournalV1 | null,
  moves: readonly AppliedMoveV1[],
): ReadonlyMap<number, string> {
  const plans = new Map<number, string>();
  const { entries } = inspectModelMind(journal, moves);
  for (const entry of entries) {
    if (!entry.discarded && entry.ply !== null && entry.plan) {
      plans.set(entry.ply, entry.plan);
    }
  }
  return plans;
}
