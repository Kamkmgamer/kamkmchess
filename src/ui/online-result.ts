/**
 * The wording of a finished online game.
 *
 * The board, the result card and the live region share one announcement, so
 * the owner reads the result once, from their own side, with the reason the
 * service published.
 */
import type { Result, Seat } from '../online/contracts.js';
import type { ResultAnnouncement } from './game-result.js';

const SIDE: Record<Seat, string> = { white: 'White', black: 'Black' };

function other(seat: Seat): Seat {
  return seat === 'white' ? 'black' : 'white';
}

/** The sentence that says how the game ended. */
export function onlineResultReason(result: Result): string {
  const loser = result.winner === null ? null : SIDE[other(result.winner)];
  switch (result.reason) {
    case 'checkmate': return 'Checkmate';
    case 'resignation': return `${loser ?? 'A player'} resigned`;
    case 'timeout': return `${loser ?? 'A player'} ran out of time`;
    case 'abandonment': return `${loser ?? 'A player'} left the game`;
    case 'illegal_move': return `${loser ?? 'A player'} made an illegal move`;
    case 'stalemate': return 'Stalemate';
    case 'repetition': return 'Threefold repetition';
    case 'fifty_move': return 'Fifty-move rule';
    case 'insufficient_material': return 'Insufficient material';
    case 'agreement': return 'Draw agreed';
    case 'opening_reply_timeout': return 'The first moves were not played in time';
    case 'abort': return 'The game ended before it started';
    default: return '';
  }
}

/**
 * The announcement of a finished game, from the side of the viewer.
 *
 * A seated owner reads "You won" or "You lost"; a spectator reads the winning
 * colour. An abort is never a scored result, so it has the neutral tone.
 */
export function onlineResultAnnouncement(result: Result, yourSeat: Seat | null): ResultAnnouncement {
  const detail = onlineResultReason(result);
  let headline: string;
  let tone: ResultAnnouncement['tone'];
  if (result.kind === 'abort') {
    headline = 'Game aborted';
    tone = 'neutral';
  } else if (result.kind === 'draw' || result.winner === null) {
    headline = 'Draw';
    tone = 'draw';
  } else if (yourSeat === null) {
    headline = `${SIDE[result.winner]} wins`;
    tone = 'neutral';
  } else if (result.winner === yourSeat) {
    headline = 'You won';
    tone = 'win';
  } else {
    headline = 'You lost';
    tone = 'loss';
  }
  return { headline, detail, tone, announcement: detail ? `${headline}. ${detail}.` : `${headline}.` };
}
