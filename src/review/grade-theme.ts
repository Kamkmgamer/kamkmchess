import { GRADE_COLORS } from './grades.js';
import type { MoveGrade } from './grades.js';

const ALL_GRADES: readonly MoveGrade[] = [
  'brilliant', 'great', 'tricky', 'best', 'excellent', 'good', 'book',
  'inaccuracy', 'mistake', 'miss', 'blunder', 'forced', 'unreviewed',
];

export interface ResolvedGradeColors {
  readonly fill: Readonly<Record<MoveGrade, string>>;
  readonly ink: Readonly<Record<MoveGrade, string>>;
}

/**
 * Read the active theme's computed `--grade-*` CSS variables from the document root
 * so canvas renderers (like Video Recap) follow the active theme too.
 */
export function resolveThemeGradeColors(): ResolvedGradeColors {
  const fill: Record<MoveGrade, string> = { ...GRADE_COLORS };
  const ink: Record<MoveGrade, string> = {
    brilliant: '#ffffff', great: '#ffffff', tricky: '#ffffff', best: '#ffffff',
    excellent: '#ffffff', good: '#ffffff', book: '#ffffff', inaccuracy: '#ffffff',
    mistake: '#ffffff', miss: '#ffffff', blunder: '#ffffff', forced: '#ffffff', unreviewed: '#ffffff',
  };
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return { fill, ink };
  }
  const style = getComputedStyle(document.documentElement);
  for (const grade of ALL_GRADES) {
    const color = style.getPropertyValue(`--grade-${grade}`).trim();
    const fg = style.getPropertyValue(`--grade-${grade}-fg`).trim();
    if (color) fill[grade] = color;
    if (fg) ink[grade] = fg;
  }
  return { fill, ink };
}

/** CSS variable reference for a verdict's fill color. */
export function gradeVar(grade: MoveGrade): string {
  return `var(--grade-${grade})`;
}

/** CSS variable reference for a verdict's accessible foreground ink. */
export function gradeFgVar(grade: MoveGrade): string {
  return `var(--grade-${grade}-fg, #ffffff)`;
}
