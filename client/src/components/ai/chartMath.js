const HOUR = 3_600_000;
const WINDOW = 7 * 24;
const MIN_PAIRS = 120;

function hourlyReturns(candles, now) {
  const returns = new Map();
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1], c = candles[i];
    // Closed, consecutive hours only.
    if (c.t - prev.t === HOUR && c.t + HOUR <= now && c.t >= now - (WINDOW + 1) * HOUR && prev.c > 0) returns.set(c.t, c.c / prev.c - 1);
  }
  return returns;
}

// Pearson correlation of 1h returns over 7 days; null when there isn't enough overlap.
export function correlation(a, b, now = Date.now()) {
  const x = hourlyReturns(a, now), y = hourlyReturns(b, now);
  const pairs = [...x].filter(([t]) => y.has(t)).map(([t, v]) => [v, y.get(t)]);
  if (pairs.length < MIN_PAIRS) return null;
  const mean = (i) => pairs.reduce((sum, p) => sum + p[i], 0) / pairs.length;
  const mx = mean(0), my = mean(1);
  let top = 0, xx = 0, yy = 0;
  for (const [p, q] of pairs) { top += (p - mx) * (q - my); xx += (p - mx) ** 2; yy += (q - my) ** 2; }
  return xx > 0 && yy > 0 ? top / Math.sqrt(xx * yy) : null;
}
