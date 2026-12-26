import { describe, expect, it } from 'vitest';
import type { ReviewLine } from '../engines/review-score.js';
import { assessMove, expectedScore } from './grades.js';
import { analyzeMoveTactics } from './tactics.js';

function line(win: number, draw: number, move = 'e2e4'): ReviewLine {
  return {
    depth: 16,
    nodes: 100_000,
    multipv: 1,
    bound: 'exact',
    score: { kind: 'cp', value: 50 },
    wdl: { win, draw, loss: 1000 - win - draw },
    pv: [move],
  };
}

function assess(best: ReviewLine, played: ReviewLine, second?: ReviewLine) {
  return assessMove({ best, played, second, uci: played.pv[0]!, bestSan: 'e4', legalCount: 20, confirmed: true });
}

describe('Chess.com Classification V2 move grading policy', () => {
  it('uses expected points thresholds: Best, Excellent, Good, Inaccuracy, Mistake, Blunder', () => {
    expect(expectedScore(line(100, 800))).toBe(0.5);
    const best = line(500, 400); // expected = 0.70
    expect(assess(best, best).grade).toBe('best');
    expect(assess(best, line(490, 400, 'd2d4')).grade).toBe('excellent'); // loss 0.01 (< 0.02)
    expect(assess(best, line(470, 400, 'd2d4')).grade).toBe('good');      // loss 0.03 (0.02–0.05)
    expect(assess(best, line(430, 400, 'd2d4')).grade).toBe('inaccuracy');// loss 0.07 (0.05–0.10)
    expect(assess(best, line(360, 400, 'd2d4')).grade).toBe('mistake');   // loss 0.14 (0.10–0.20)
    expect(assess(best, line(200, 400, 'g2g4')).grade).toBe('blunder');   // loss 0.30 (>= 0.20)
  });

  it('classifies Book moves inside opening theory when not a blunder', () => {
    const best = line(300, 600);
    const result = assessMove({
      best,
      played: line(290, 600, 'e2e4'),
      second: undefined,
      uci: 'e2e4',
      bestSan: 'e4',
      legalCount: 20,
      confirmed: true,
      isBookMove: true,
      openingName: 'Italian Game',
    });
    expect(result.grade).toBe('book');
    expect(result.explanation).toContain('Italian Game');
  });

  it('awards Brilliant (!!) for a verified top-choice piece sacrifice in a non-trivial position', () => {
    // Greek gift style bishop sacrifice Bxh7+ where the bishop lands on an attacked square (by king)
    const fen = 'r1bq1rk1/ppp2ppp/2n2n2/3pp3/1b1P4/2NBPN2/PPP2PPP/R1BQK2R w KQ - 0 7';
    const tactics = analyzeMoveTactics(fen, 'd3h7', 'd3h7');
    expect(tactics.isSacrifice).toBe(true);
    expect(tactics.sacrificedPiece).toBe('bishop');

    const best = line(650, 250, 'd3h7'); // expected 0.775
    const second = { ...line(350, 450, 'e1g1'), multipv: 2 };
    const verdict = assessMove({
      best, played: best, second, uci: 'd3h7', bestSan: 'Bxh7+', legalCount: 30, confirmed: true, tactics,
    });
    expect(verdict.grade).toBe('brilliant');
    expect(verdict.explanation).toContain('Brilliant');
  });

  it('awards Great (!) for the only good move in a critical position', () => {
    const best = line(500, 400); // 0.70
    const second = { ...line(200, 400, 'd2d4'), multipv: 2 }; // 0.40 (gap 0.30 >= 0.15)
    expect(assess(best, best, second).grade).toBe('great');
  });

  it('awards Tricky (!?) for a Good/Inaccuracy move posing a practical fork or sacrifice threat', () => {
    // Knight forks King and Rook with Nxc7+, while another move is objectively slightly better
    const fen = 'r3k3/ppp2ppp/8/3N4/8/8/PPP2PPP/4K3 w q - 0 1';
    const tactics = analyzeMoveTactics(fen, 'd5c7', 'e1d2');
    expect(tactics.isFork).toBe(true);
    const best = line(600, 300, 'e1d2');    // expected 0.75
    const played = line(540, 300, 'd5c7');  // expected 0.69 -> loss 0.06 (inaccuracy range)
    const verdict = assessMove({
      best, played, second: undefined, uci: 'd5c7', bestSan: 'Kd2', legalCount: 25, confirmed: true, tactics,
    });
    expect(verdict.grade).toBe('tricky');
    expect(verdict.explanation).toContain('Tricky');
  });

  it('awards Miss (✕) when failing to capitalize on an opponent blunder or missing forced mate', () => {
    const best = line(700, 200, 'd1h5');   // expected 0.80
    const played = line(250, 500, 'a2a3'); // expected 0.50 -> loss 0.30, opponent just blundered
    const missAfterBlunder = assessMove({
      best, played, second: undefined, uci: 'a2a3', bestSan: 'Qh5', legalCount: 20, confirmed: true,
      opponentPrevGrade: 'blunder',
    });
    expect(missAfterBlunder.grade).toBe('miss');

    const mateBest = { ...line(1000, 0, 'd1h5'), score: { kind: 'mate' as const, value: 2 } };
    const missMate = assessMove({
      best: mateBest, played: line(300, 500, 'a2a3'), second: undefined, uci: 'a2a3', bestSan: 'Qh5', legalCount: 20, confirmed: true,
    });
    expect(missMate.grade).toBe('miss');
    expect(missMate.explanation).toContain('forced checkmate');
  });

  it('keeps shallow, bounded, or inconsistent assessments uncertain', () => {
    const best = line(300, 500);
    expect(assess({ ...best, depth: 4 }, line(0, 100)).grade).toBe('unreviewed');
    expect(assess({ ...best, bound: 'lower' }, line(0, 100)).grade).toBe('unreviewed');
    expect(assess(line(0, 100), line(500, 400)).grade).toBe('unreviewed');
  });

  it('does not mistake a shorter forced loss for a fresh blunder', () => {
    const best = { ...line(0, 0), score: { kind: 'mate' as const, value: -8 } };
    const played = { ...line(0, 0, 'd2d4'), score: { kind: 'mate' as const, value: -2 } };
    expect(assess(best, played)).toMatchObject({ grade: 'good', loss: 0 });
    expect(assess(line(200, 700), played).explanation).toContain('forced checkmate');
  });

  it('classifies allowing a shallow forced checkmate as a blunder rather than uncertain', () => {
    const best = line(350, 400, 'e2e4');
    const played = { ...line(0, 0, 'g2g4'), depth: 2, score: { kind: 'mate' as const, value: -1 } };
    const result = assess(best, played);
    expect(result.grade).toBe('blunder');
    expect(result.explanation).toContain('forced checkmate');
  });
});
