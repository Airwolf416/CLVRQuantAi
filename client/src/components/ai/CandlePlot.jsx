import { useEffect, useRef, useState } from "react";

const MA = 20;
const LEVEL_STYLE = { entry: ["#e8c96d", "4 3"], target: ["#2fd48a", null], stop: ["#ff5c6c", null] };

export const price = (n) => {
  const size = Math.abs(n);
  const digits = size >= 1000 ? 0 : size >= 10 ? 2 : size >= 1 ? 4 : size >= 0.001 ? 5 : 8;
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
// Viewer's own time zone.
export const timeLabel = (t) => new Date(t).toLocaleString("en-US", { weekday: "short", hour: "numeric" }).replace(",", "");
// Same vertical padding for every symbol, as a share of its visible high-low range.
export const PADDING = 0.08;

export function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(340);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export const visibleCount = (width) => Math.max(24, Math.min(60, Math.floor((width - 54) / 7)));

export default function CandlePlot({ all, width, height, name, plotKey, stale, tick, levels = [] }) {
  const count = visibleCount(width);
  const candles = all.slice(-count);
  const last = candles[candles.length - 1];
  const right = 54, bottom = 18, top = 6;
  const w = width - right;
  const volumeHeight = Math.round((height - bottom - top) * 0.16);
  const h = height - bottom - top - volumeHeight;
  const maxVolume = Math.max(0, ...candles.map((c) => c.v || 0));
  const offset = all.length - candles.length;
  const ma = candles.map((_, i) => {
    const end = offset + i + 1;
    if (end < MA) return null;
    return all.slice(end - MA, end).reduce((sum, c) => sum + c.c, 0) / MA;
  });
  const values = candles.flatMap((c) => [c.h, c.l]).concat(ma.filter((v) => v != null));
  const low = Math.min(...values), high = Math.max(...values);
  const pad = (high - low) * PADDING || high * 0.001;
  const y = (v) => top + h - ((v - (low - pad)) / (high - low + 2 * pad)) * h;
  const step = w / candles.length;
  const x = (i) => i * step + step / 2;
  const lastY = y(last.c);
  // Axis decimals follow the gridline spacing, so labels are distinct but not noisy.
  const gap = (high - low) / 3;
  const digits = gap > 0 ? Math.min(8, Math.max(0, Math.ceil(-Math.log10(gap)) + 1)) : 2;
  const axis = (v) => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  // Levels beyond the price range sit at the edge with an arrow instead of rescaling the chart.
  let previous = -Infinity;
  const labelled = levels.map((l) => {
    const off = l.value > high + pad ? "▲" : l.value < low - pad ? "▼" : null;
    return { ...l, off, y: off === "▲" ? top : off === "▼" ? top + h : y(l.value) };
  }).sort((a, b) => a.y - b.y || b.value - a.value).map((l) => {
    previous = Math.max(l.y - 3, previous + 11, 9);
    return { ...l, labelY: previous };
  });

  return (
    <svg width={width} height={height} role="img" aria-label={`${name} 1 hour candlestick chart, last price ${price(last.c)}`}>
      <g key={plotKey} className="ti-plot">
        {[0, 1, 2, 3].map((i) => {
          const v = low + ((high - low) * i) / 3;
          return (
            <g key={i}>
              <line x1="0" x2={w} y1={y(v)} y2={y(v)} stroke="rgba(138,149,173,.12)" />
              {Math.abs(y(v) - lastY) > 12 && <text x={w + 4} y={y(v) + 3} fill="#667089" fontSize="9" fontFamily="IBM Plex Mono, monospace">{axis(v)}</text>}
            </g>
          );
        })}
        {maxVolume > 0 && candles.map((c, i) => (c.v > 0 ? (
          <rect key={`v${c.t}`} className="ti-volume" x={x(i) - step * 0.3} width={step * 0.6} y={height - bottom - (c.v / maxVolume) * volumeHeight} height={(c.v / maxVolume) * volumeHeight} fill={c.c >= c.o ? "#2fd48a" : "#ff5c6c"} opacity=".28" />
        ) : null))}
        {candles.map((c, i) => {
          const color = c.c >= c.o ? "#2fd48a" : "#ff5c6c";
          return (
            <g key={c.t} stroke={color} fill={color} className="ti-candle" style={{ animationDelay: `${Math.round((i / candles.length) * 250)}ms` }}>
              <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} />
              <rect x={x(i) - step * 0.3} width={step * 0.6} y={y(Math.max(c.o, c.c))} height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} />
            </g>
          );
        })}
        <polyline className="ti-ma" pathLength="1" fill="none" stroke="#e8c96d" strokeWidth="1.2" points={ma.map((v, i) => (v == null ? "" : `${x(i)},${y(v)}`)).join(" ")} />
        {[0.12, 0.38, 0.64, 0.9].map((f) => {
          const i = Math.floor((candles.length - 1) * f);
          return <text key={f} x={x(i)} y={height - 4} textAnchor="middle" fill="#667089" fontSize="9" fontFamily="IBM Plex Mono, monospace" data-time={candles[i].t}>{timeLabel(candles[i].t)}</text>;
        })}
        {labelled.map((l) => {
          const [color, dash] = LEVEL_STYLE[l.kind];
          return (
            <g key={l.kind} className="ti-level" data-testid={`chart-level-${l.kind}`}>
              {!l.off && <line x1="0" x2={w} y1={l.y} y2={l.y} stroke={color} strokeDasharray={dash || undefined} />}
              <text x="3" y={l.labelY} fill={color} fontSize="9" fontWeight="600" fontFamily="IBM Plex Mono, monospace" stroke="#0b0f1a" strokeWidth="3" paintOrder="stroke">{l.off ? `${l.off} ` : ""}{l.label} {price(l.value)}</text>
            </g>
          );
        })}
      </g>
      <g className="ti-tag" style={{ transform: `translateY(${lastY}px)` }} data-testid="chart-last-price">
        <line x1="0" x2={w} y1="0" y2="0" stroke="rgba(232,201,109,.5)" strokeDasharray="3 3" />
        <rect x={w + 1} y="-8" width={right - 2} height="16" rx="4" fill={stale ? "#5b647a" : "#c9a84c"} />
        {tick?.dir && <rect key={tick.n} className={`ti-tag-flash ti-tag-flash--${tick.dir}`} x={w + 1} y="-8" width={right - 2} height="16" rx="4" />}
        <text x={w + right / 2} y="3" textAnchor="middle" fill="#05070d" fontSize="9" fontWeight="600" fontFamily="IBM Plex Mono, monospace">{price(last.c)}</text>
      </g>
    </svg>
  );
}
