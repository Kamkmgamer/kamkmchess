import { GRADE_LABELS } from '../review/grades.js';
import type { MoveGrade } from '../review/grades.js';

interface GlyphProps {
  readonly grade: MoveGrade;
  readonly size?: number;
}

/** Crisp vector glyph or typographic chess mark (zero platform-dependent emojis). */
export function VerdictGlyph({ grade, size = 12 }: GlyphProps) {
  switch (grade) {
    case 'brilliant':
      return <span className="verdict-glyph-text" aria-hidden="true">!!</span>;
    case 'great':
      return <span className="verdict-glyph-text" aria-hidden="true">!</span>;
    case 'tricky':
      return <span className="verdict-glyph-text" aria-hidden="true">!?</span>;
    case 'inaccuracy':
      return <span className="verdict-glyph-text" aria-hidden="true">?!</span>;
    case 'mistake':
      return <span className="verdict-glyph-text" aria-hidden="true">?</span>;
    case 'blunder':
      return <span className="verdict-glyph-text" aria-hidden="true">??</span>;
    case 'best':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="currentColor">
          <path d="M8 1.4l1.95 4.08 4.5.62-3.27 3.16.79 4.48L8 11.6l-3.97 2.14.79-4.48L1.55 6.1l4.5-.62z" />
        </svg>
      );
    case 'excellent':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.2 8.4l3.1 3.1 6.3-6.6M8.1 11.5l5.7-6" />
        </svg>
      );
    case 'good':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5l3.2 3.2L13 4.8" />
        </svg>
      );
    case 'book':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 3.5h4a1.8 1.8 0 0 1 1.5.8 1.8 1.8 0 0 1 1.5-.8h4v9h-4a1.8 1.8 0 0 0-1.5.8 1.8 1.8 0 0 0-1.5-.8h-4zM8 4.3v8.8" />
        </svg>
      );
    case 'miss':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      );
    case 'forced':
      return (
        <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8h10m-4-4 4 4-4 4" />
        </svg>
      );
    default:
      return <span className="verdict-glyph-text" aria-hidden="true">·</span>;
  }
}

export function VerdictBadge({ grade, size = 'md', withLabel = false }: {
  readonly grade: MoveGrade;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly withLabel?: boolean;
}) {
  const glyphSize = size === 'sm' ? 10 : size === 'lg' ? 14 : 12;
  if (withLabel) {
    return (
      <span className="verdict-pill" data-grade={grade}>
        <VerdictGlyph grade={grade} size={glyphSize} />
        <span>{GRADE_LABELS[grade]}</span>
      </span>
    );
  }
  return (
    <span className={`verdict-dot verdict-dot-${size}`} data-grade={grade} title={GRADE_LABELS[grade]} aria-hidden="true">
      <VerdictGlyph grade={grade} size={glyphSize} />
    </span>
  );
}
