import { useState, type ReactNode } from 'react';

// Small inline-SVG charts for the dashboard. Colors come from CSS custom
// properties (--series-1..3, see styles.css), validated for both themes.
const W = 560;
const H = 180;
const PAD = { l: 28, r: 8, t: 10, b: 22 };

export function Tooltip({ children }: { children: ReactNode }) {
  return <div className="viz-tip">{children}</div>;
}

export type Series = { key: string; label: string; color: string };

// Stacked bars: one bar per week, segments per series with a 2px surface gap,
// rounded data-end, per-bar hover tooltip.
export function StackedBars({ labels, series, values, format }: { labels: string[]; series: Series[]; values: number[][]; format?: (i: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = values.map((v) => v.reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...totals);
  const n = labels.length;
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const slot = innerW / n;
  const bw = Math.min(28, slot * 0.6);
  const y = (v: number) => PAD.t + innerH - (v / max) * innerH;
  const ticks = [0, max / 2, max].map((v) => Math.round(v));
  return (
    <div className="viz" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Friction per week by root cause">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="viz-grid" />
            <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" className="viz-axis">{t}</text>
          </g>
        ))}
        {labels.map((lab, i) => {
          const x = PAD.l + slot * i + (slot - bw) / 2;
          let acc = 0;
          const segs = series.map((s, k) => {
            const v = values[i][k];
            const y1 = y(acc + v);
            const h = Math.max(0, y(acc) - y1 - (v > 0 && acc > 0 ? 2 : 0));
            acc += v;
            return v > 0 ? <rect key={s.key} x={x} y={y1} width={bw} height={h} rx={k === series.length - 1 || acc === totals[i] ? 3 : 0} fill={s.color} opacity={hover === null || hover === i ? 1 : 0.45} /> : null;
          });
          return (
            <g key={lab} onMouseEnter={() => setHover(i)}>
              <rect x={PAD.l + slot * i} y={PAD.t} width={slot} height={innerH} fill="transparent" />
              {segs}
              <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="viz-axis">{lab}</text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <Tooltip>
          <b>{format ? format(hover) : labels[hover]}</b> · {totals[hover]} total
          {series.map((s, k) => (
            <div key={s.key}><i style={{ background: s.color }} /> {s.label} {values[hover][k]}</div>
          ))}
        </Tooltip>
      )}
      <div className="viz-legend">
        {series.map((s) => (
          <span key={s.key}><i style={{ background: s.color }} /> {s.label}</span>
        ))}
      </div>
    </div>
  );
}

// One line over the weeks, with markers, crosshair tooltip and the last value labeled.
export function Line({ labels, values, color, unit, format }: { labels: string[]; values: Array<number | null>; color: string; unit?: string; format?: (i: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const nums = values.filter((v): v is number => v !== null);
  const max = Math.max(1, ...nums);
  const n = labels.length;
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (innerW / Math.max(1, n - 1)) * i;
  const y = (v: number) => PAD.t + innerH - (v / max) * innerH;
  const d = values.map((v, i) => (v === null ? null : `${i === 0 || values[i - 1] === null ? 'M' : 'L'}${x(i)},${y(v)}`)).filter(Boolean).join(' ');
  const last = [...values].reverse().findIndex((v) => v !== null);
  const lastIdx = last === -1 ? -1 : n - 1 - last;
  const fmt = (v: number) => `${v}${unit ?? ''}`;
  return (
    <div className="viz" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Trend per week">
        {[0, max / 2, max].map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="viz-grid" />
            <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" className="viz-axis">{Math.round(t * 10) / 10}</text>
          </g>
        ))}
        <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {values.map((v, i) => (
          <g key={labels[i]} onMouseEnter={() => setHover(i)}>
            <rect x={x(i) - innerW / n / 2} y={PAD.t} width={innerW / n} height={innerH} fill="transparent" />
            {hover === i && <line x1={x(i)} x2={x(i)} y1={PAD.t} y2={PAD.t + innerH} className="viz-cross" />}
            {v !== null && <circle cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4} fill={color} className="viz-dot" />}
            {v !== null && i === lastIdx && hover === null && (
              <text x={x(i) - 8} y={y(v) - 8} textAnchor="end" className="viz-label">{fmt(v)}</text>
            )}
            <text x={x(i)} y={H - 6} textAnchor="middle" className="viz-axis">{labels[i]}</text>
          </g>
        ))}
      </svg>
      {hover !== null && (
        <Tooltip>
          <b>{format ? format(hover) : labels[hover]}</b> · {values[hover] === null ? 'no analyzed sessions' : fmt(values[hover] as number)}
        </Tooltip>
      )}
    </div>
  );
}
