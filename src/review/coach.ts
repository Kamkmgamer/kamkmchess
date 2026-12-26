import {
  createAnthropicMessagesDecoder,
  createChatCompletionsDecoder,
  createResponsesDecoder,
  encodeAnthropicMessagesRequest,
  encodeChatCompletionsRequest,
  encodeResponsesRequest,
} from '../providers/protocols/index.js';
import type { ProtocolGenerationConfig, ProtocolStreamDecoder, ProviderProtocol } from '../providers/protocols/index.js';
import {
  hasCurrentDisclosureConsent,
  prepareGenerationRequest,
} from '../providers/connections/index.js';
import type { ConnectionNamespace, ConnectionProfile, ConnectionStore } from '../providers/connections/index.js';
import { fetchProvider } from '../providers/transport.js';
import { readPrivateAgentCatalog } from '../accounts/agent-catalog.js';
import type { PrivateAgentEntry } from '../accounts/agent-catalog.js';
import { buildCoachPrompt } from './metrics.js';
import type { ReviewedMove } from './review.js';

export type CoachModelChoice = PrivateAgentEntry;

export async function listCoachModels(
  connectionStore: ConnectionStore,
  namespace: ConnectionNamespace,
): Promise<readonly CoachModelChoice[]> {
  return readPrivateAgentCatalog({ connectionStore: Promise.resolve(connectionStore), namespace });
}

function protocolOf(profile: ConnectionProfile): ProviderProtocol {
  return profile.protocol === 'messages' ? 'anthropic-messages' : profile.protocol;
}

function createDecoder(protocol: ProviderProtocol, status: number): ProtocolStreamDecoder {
  if (protocol === 'anthropic-messages') return createAnthropicMessagesDecoder({ httpStatus: status });
  if (protocol === 'responses') return createResponsesDecoder({ httpStatus: status });
  return createChatCompletionsDecoder({ httpStatus: status });
}

/**
 * Ask a user-connected browser AI model to explain a reviewed move in plain language.
 * Credentials never leave the browser (except through the user's consented provider route).
 */
export async function explainMoveWithAi(options: {
  readonly connectionStore: ConnectionStore;
  readonly namespace: ConnectionNamespace;
  readonly choice: CoachModelChoice;
  readonly move: ReviewedMove;
  readonly bestContinuation: string;
  readonly playedContinuation: string;
  readonly opening: string | null;
  readonly whiteName: string;
  readonly blackName: string;
  readonly signal: AbortSignal;
}): Promise<string> {
  const { connectionStore, namespace, choice, move, bestContinuation, playedContinuation, opening, whiteName, blackName, signal } = options;
  const profile = await connectionStore.getProfile(namespace, choice.selection.connectionId);
  if (!profile) throw new Error('The selected AI connection is no longer saved.');
  const disclosure = await connectionStore.getDisclosureChoice(namespace, profile);
  if (!hasCurrentDisclosureConsent(profile, disclosure)) {
    throw new Error('Allow this connection in New game before using it as a coach.');
  }
  const resolution = await connectionStore.resolveCredentials(namespace, profile);
  if (resolution.status !== 'bound') {
    throw new Error('Reconnect your AI provider key to use AI Coach.');
  }

  const prompt = buildCoachPrompt({
    move,
    bestContinuation,
    playedContinuation,
    opening,
    whiteName,
    blackName,
  });

  const protocol = protocolOf(profile);
  const config: ProtocolGenerationConfig = {
    model: choice.selection.modelRoutingId,
    maxOutputTokens: 512,
  };
  const history = {
    instructions: prompt.instructions,
    records: [{ id: 'coach-1', role: 'user' as const, text: prompt.userPrompt }],
  };
  const encoded = protocol === 'anthropic-messages'
    ? encodeAnthropicMessagesRequest(history, config)
    : protocol === 'responses'
      ? encodeResponsesRequest(history, config)
      : encodeChatCompletionsRequest(history, config);

  const prepared = prepareGenerationRequest(profile, resolution.credentials, JSON.stringify(encoded.body), config);
  const response = await fetchProvider(prepared.url, { ...prepared.init, signal });
  if (!response.ok) {
    throw new Error(`Coach request failed (HTTP ${response.status}).`);
  }
  const decoder = createDecoder(protocol, response.status);
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        if (signal.aborted) throw new DOMException('Coach request stopped.', 'AbortError');
        const chunk = await reader.read();
        if (chunk.done) break;
        decoder.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    decoder.push(new TextEncoder().encode(await response.text()));
  }
  const result = decoder.finish();
  const text = result.answerText.trim();
  if (!text) throw new Error('The AI coach returned an empty explanation. Try again.');
  return text;
}
