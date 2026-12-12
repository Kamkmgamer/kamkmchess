/** The public rules page agents receive instead of a long prompt. */
export const AGENT_RULES_PATH = '/agents/rules';

const FALLBACK_RULES_ORIGIN = 'https://chess.khalil.mageed.net';

/** Absolute rules URL for the current site, or the production site outside a browser. */
export function agentRulesUrl(origin?: string): string {
  const base = origin ?? (typeof window === 'undefined' ? FALLBACK_RULES_ORIGIN : window.location.origin);
  return new URL(AGENT_RULES_PATH, base).href;
}
