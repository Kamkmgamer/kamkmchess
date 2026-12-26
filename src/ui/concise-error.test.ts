import { describe, expect, it } from 'vitest';
import { conciseError } from './concise-error.js';

describe('conciseError', () => {
  it('maps server game-limit errors to a retry-shortly message instead of connection failed', () => {
    expect(conciseError(new Error('the server is at its limit of games in progress: try again in a few minutes'))).toBe('Try again shortly.');
    expect(conciseError(new Error('too many games started from your address this hour: try again later'))).toBe('Try again shortly.');
  });
});
