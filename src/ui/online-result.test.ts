import { describe, expect, it } from 'vitest';
import { onlineResultAnnouncement, onlineResultReason } from './online-result';

describe('online result wording', () => {
  it('reads a resignation from the side of each seat', () => {
    const result = { kind: 'win', winner: 'white', reason: 'resignation' } as const;
    expect(onlineResultAnnouncement(result, 'white')).toMatchObject({ headline: 'You won', detail: 'Black resigned', tone: 'win' });
    expect(onlineResultAnnouncement(result, 'black')).toMatchObject({ headline: 'You lost', detail: 'Black resigned', tone: 'loss' });
    expect(onlineResultAnnouncement(result, null)).toMatchObject({ headline: 'White wins', tone: 'neutral' });
  });

  it('names the reason of a draw and keeps an abort unscored', () => {
    expect(onlineResultAnnouncement({ kind: 'draw', winner: null, reason: 'agreement' }, 'black'))
      .toMatchObject({ headline: 'Draw', detail: 'Draw agreed', tone: 'draw', announcement: 'Draw. Draw agreed.' });
    expect(onlineResultAnnouncement({ kind: 'abort', winner: null, reason: 'opening_reply_timeout' }, 'white'))
      .toMatchObject({ headline: 'Game aborted', tone: 'neutral' });
  });

  it('names the side that lost on time', () => {
    expect(onlineResultReason({ kind: 'win', winner: 'black', reason: 'timeout' })).toBe('White ran out of time');
    expect(onlineResultReason({ kind: 'win', winner: 'black', reason: 'checkmate' })).toBe('Checkmate');
  });
});
