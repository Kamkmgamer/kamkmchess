import { describe, expect, it } from 'vitest';
import { reviewedGame } from '../../tests/support/recap.js';
import { musicScore, synthesize } from './music.js';
import { planRecap } from './timeline.js';

function decisiveGame() {
  const review = reviewedGame();
  return { ...review, moves: review.moves.map(move => move.ply === 3 ? { ...move, grade: 'blunder' as const } : move) };
}

describe('recap soundtrack', () => {
  it('renders chunks that join into exactly the one long render', () => {
    const timeline = planRecap(decisiveGame());
    const rate = 8000, seconds = 6;
    const left = new Float32Array(rate * seconds), right = new Float32Array(rate * seconds);
    synthesize(timeline, 0, left, right, rate, 0.65);
    const joined = new Float32Array(rate * seconds);
    for (let chunk = 0; chunk < seconds; chunk += 2) {
      const part = new Float32Array(rate * 2);
      synthesize(timeline, chunk, part, new Float32Array(rate * 2), rate, 0.65);
      joined.set(part, chunk * rate);
    }
    expect(joined).toEqual(left);
    expect(left.every(value => Math.abs(value) <= 0.98)).toBe(true);
    expect(Math.sqrt(left.reduce((sum, value) => sum + value * value, 0) / left.length)).toBeGreaterThan(0.01);
  });
  it('drops the groove for the beat before a decisive move and hits on its landing', () => {
    const timeline = planRecap(decisiveGame());
    const beat = 60 / timeline.bpm;
    const notes = musicScore(timeline);
    for (const scene of timeline.scenes.filter(scene => scene.key)) {
      expect(notes.some(note => note.voice === 'crash' && note.start === scene.land)).toBe(true);
      expect(notes.some(note => note.voice === 'kick' && Math.abs(note.start - (scene.land - beat)) < 1e-9)).toBe(false);
    }
    expect(notes.filter(note => note.voice === 'tock')).toHaveLength(timeline.review.moves.length);
  });
});
