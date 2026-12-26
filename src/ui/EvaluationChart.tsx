import { useId } from 'react';
import type { MoveGrade } from '../review/grades.js';
import { gradeVar } from '../review/grade-theme.js';
import type { EvalGraphPoint } from '../review/metrics.js';

interface Props {
  readonly points: readonly EvalGraphPoint[];
  readonly selectedPly: number;
  readonly onSelect: (ply: number) => void;
}

const MARKER_GRADES = new Set<MoveGrade>([
  'brilliant', 'great', 'tricky', 'inaccuracy', 'mistake', 'miss', 'blunder',
]);

/** Interactive SVG advantage graph showing White's winning chances across every move. */
export function EvaluationChart({ points, selectedPly, onSelect }: Props) {
  const clipId = useId();
  if (points.length === 0) return null;
  const width = 360;
  const height = 84;
  const padX = 6;
  const padY = 6;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const midY = padY + plotH / 2;

  const xFor = (index: number) => points.length <= 1 ? padX + plotW / 2 : padX + (index / (points.length - 1)) * plotW;
  const yFor = (whitePercent: number) => padY + ((100 - whitePercent) / 100) * plotH;

  const coords = points.map((pt, i) => [xFor(i), yFor(pt.whitePercent)] as const);
  const linePath = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const firstX = coords[0]![0].toFixed(1);
  const lastX = coords[coords.length - 1]![0].toFixed(1);
  const areaPath = `${linePath} L${lastX},${midY.toFixed(1)} L${firstX},${midY.toFixed(1)} Z`;

  const selectedIndex = points.findIndex(pt => pt.ply === selectedPly);
  const selectedX = selectedIndex >= 0 ? coords[selectedIndex]![0] : null;
  const selectedY = selectedIndex >= 0 ? coords[selectedIndex]![1] : null;
  const aboveId = `eval-above-${clipId}`;
  const belowId = `eval-below-${clipId}`;

  return (
    <div className="eval-chart" role="group" aria-label="Evaluation graph">
      <svg viewBox={`0 0 ${width} ${height}`} className="eval-chart-svg" role="img" aria-label="Game evaluation over time">
        <defs>
          <clipPath id={aboveId}>
            <rect x={padX} y={padY} width={plotW} height={plotH / 2} />
          </clipPath>
          <clipPath id={belowId}>
            <rect x={padX} y={midY} width={plotW} height={plotH / 2} />
          </clipPath>
        </defs>
        <rect x={padX} y={padY} width={plotW} height={plotH} rx={4} className="eval-chart-bg" />
        <line x1={padX} y1={midY} x2={width - padX} y2={midY} className="eval-chart-midline" />
        <path d={areaPath} className="eval-chart-white-area" clipPath={`url(#${aboveId})`} />
        <path d={areaPath} className="eval-chart-black-area" clipPath={`url(#${belowId})`} />
        <path d={linePath} fill="none" strokeLinejoin="round" className="eval-chart-line" />
        {selectedX !== null && (
          <line x1={selectedX} y1={padY} x2={selectedX} y2={height - padY} className="eval-chart-cursor" />
        )}
        {points.map((pt, i) => {
          const isKeyMarker = MARKER_GRADES.has(pt.grade);
          const [cx, cy] = coords[i]!;
          const isSelected = pt.ply === selectedPly;
          const dotColor = isKeyMarker ? gradeVar(pt.grade) : 'var(--green)';
          return (
            <g key={pt.ply} className="eval-chart-hit" onClick={() => onSelect(pt.ply)}>
              <title>{`${pt.label} · ${pt.mate !== null ? `M${Math.abs(pt.mate)}` : `${pt.whiteCp >= 0 ? '+' : ''}${(pt.whiteCp / 100).toFixed(1)}`}`}</title>
              <rect
                x={Math.max(padX, cx - Math.max(4, plotW / Math.max(2, points.length * 2)))}
                y={padY}
                width={Math.max(8, plotW / Math.max(1, points.length))}
                height={plotH}
                fill="transparent"
                style={{ cursor: 'pointer' }}
              />
              {(isKeyMarker || isSelected) && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSelected ? 4.4 : 2.9}
                  fill={dotColor}
                  stroke={isSelected ? 'var(--panel)' : 'none'}
                  strokeWidth={isSelected ? 1.5 : 0}
                  style={{ pointerEvents: 'none' }}
                />
              )}
            </g>
          );
        })}
        {selectedX !== null && selectedY !== null && (
          <circle cx={selectedX} cy={selectedY} r={4.4} fill="none" stroke="var(--ink)" strokeWidth={1.35} style={{ pointerEvents: 'none' }} />
        )}
      </svg>
    </div>
  );
}
