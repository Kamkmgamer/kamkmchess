import { describe, expect, it } from 'vitest';
import { GRADE_COLORS } from './grades.js';
import type { MoveGrade } from './grades.js';
import { gradeFgVar, gradeVar, resolveThemeGradeColors } from './grade-theme.js';

const ALL_GRADES: readonly MoveGrade[] = [
  'brilliant', 'great', 'tricky', 'best', 'excellent', 'good', 'book',
  'inaccuracy', 'mistake', 'miss', 'blunder', 'forced', 'unreviewed',
];

describe('theme-adaptive move verdict tokens', () => {
  it('resolves fill and ink colors for every move verdict with SSR fallback', () => {
    const resolved = resolveThemeGradeColors();
    for (const grade of ALL_GRADES) {
      expect(resolved.fill[grade]).toBe(GRADE_COLORS[grade]);
      expect(resolved.ink[grade]).toMatch(/^#/);
      expect(gradeVar(grade)).toBe(`var(--grade-${grade})`);
      expect(gradeFgVar(grade)).toBe(`var(--grade-${grade}-fg, #ffffff)`);
    }
  });

  it('reads computed CSS custom properties when running in a themed document', () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    const originalGetComputedStyle = globalThis.getComputedStyle;
    const props = new Map<string, string>([
      ['--grade-brilliant', '#36d4c4'],
      ['--grade-brilliant-fg', '#082322'],
      ['--grade-tricky', '#f06cb8'],
      ['--grade-tricky-fg', '#1c0f38'],
      ['--grade-blunder', '#f5587a'],
      ['--grade-blunder-fg', '#26050d'],
    ]);
    try {
      Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: { documentElement: {} }, configurable: true });
      Object.defineProperty(globalThis, 'getComputedStyle', {
        value: () => ({ getPropertyValue: (name: string) => props.get(name) ?? '' }),
        configurable: true,
      });
      const resolved = resolveThemeGradeColors();
      expect(resolved.fill.brilliant).toBe('#36d4c4');
      expect(resolved.ink.brilliant).toBe('#082322');
      expect(resolved.fill.tricky).toBe('#f06cb8');
      expect(resolved.ink.tricky).toBe('#1c0f38');
      expect(resolved.fill.blunder).toBe('#f5587a');
      expect(resolved.ink.blunder).toBe('#26050d');
      expect(resolved.fill.best).toBe(GRADE_COLORS.best);
    } finally {
      Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true });
      Object.defineProperty(globalThis, 'getComputedStyle', { value: originalGetComputedStyle, configurable: true });
    }
  });
});
