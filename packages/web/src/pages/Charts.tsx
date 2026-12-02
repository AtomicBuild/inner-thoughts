import { useState } from 'react';

// One small, single-color weekly bar chart. Weeks without analyzed sessions
// get no bar (a dash on the axis) instead of a misleading zero. The latest
// week is drawn in full color, earlier weeks lighter, so the eye lands on "now".
const W = 520;
const H = 140;
const PAD = { l: 8, r: 8, t: 18, b: 20 };

export function WeekBars({ labels, values, format, describe }: {
  labels: string[];
  values: Array<number | null>;
  format?: (i: number) => string;
  describe: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const nums = values.filter((v): v is number => v !== null);
  const max = Math.max(0.1, ...nums);
  const n = labels.length;
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const slot = innerW / Math.max(1, n);
  const bw = Math.min(26, slot * 0.55);
  const y = (v: number) => PAD.t + innerH - (v / max) * innerH;
  const lastIdx = values.reduce<number>((acc, v, i) => (v !== null ? i : acc), -1);
  const shown = hover ?? lastIdx;
  return (
    <div className="viz" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Weekly values">
        <line x1={PAD.l} x2={W - PAD.r} y1={PAD.t + innerH} y2={PAD.t + innerH} className="viz-grid" />
        {labels.map((lab, i) => {
          const v = values[i];
          const x = PAD.l + slot * i + (slot - bw) / 2;
          const active = i === shown;
          return (
            <g key={lab} onMouseEnter={() => setHover(i)}>
              <rect x={PAD.l + slot * i} y={0} width={slot} height={H} fill="transparent" />
              {v !== null && v > 0 && (
                <rect x={x} y={y(v)} width={bw} height={PAD.t + innerH - y(v)} rx={3} className={active ? 'viz-bar on' : 'viz-bar'} />
              )}
              {v !== null && active && (
                <text x={x + bw / 2} y={y(v) - 5} textAnchor="middle" className="viz-label">{v}</text>
              )}
              <text x={x + bw / 2} y={H - 5} textAnchor="middle" className={active ? 'viz-axis on' : 'viz-axis'}>{v === null ? '–' : lab}</text>
            </g>
          );
        })}
      </svg>
      <div className="viz-caption muted small">
        {shown === -1
          ? 'No analyzed sessions yet.'
          : <>{format ? format(shown) : labels[shown]}: {values[shown] === null ? 'no analyzed sessions' : describe(values[shown] as number)}</>}
      </div>
    </div>
  );
}
