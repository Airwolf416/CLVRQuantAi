// Verifies historical price claims (past highs, lows, spikes, collapses,
// percentage bounces/drops) in Chart AI narratives against live platform
// daily candle data before they are shown to the user.
//
// Any claim that cannot be verified against the candle data is explicitly
// labeled "unverified" in the output rather than stated as fact.

export interface DailyCandle {
  t: number; // epoch ms
  o?: number;
  h: number;
  l: number;
  c: number;
}

export interface HistoricalClaimCheck {
  claim: string;
  kind: "month_high" | "month_low" | "range_high" | "range_low" | "pct_move";
  claimed_price: number | null;
  claimed_pct: number | null;
  claimed_month: string | null;
  actual_value: number | null;
  verified: boolean;
  status: "verified" | "unverified";
  note: string;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function fmtPriceCompact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return `$${n.toFixed(0)}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(5).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function monthKeyFromTs(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function parseMonthKey(monthWord: string, yearStr?: string, defaultYear = 2026): string | null {
  const idx = MONTH_INDEX[monthWord.toLowerCase()];
  if (idx === undefined) return null;
  const yr = yearStr ? Number(yearStr) : defaultYear;
  if (!Number.isFinite(yr)) return null;
  return `${yr}-${String(idx + 1).padStart(2, "0")}`;
}

/**
 * Check historical price/move claims in a narrative string against daily candles.
 * Returns the annotated text (unverified claims tagged "(unverified)") and the
 * structured list of checks.
 */
export function verifyHistoricalPriceClaims(
  text: string,
  candles: DailyCandle[],
  options: { tolerancePct?: number; defaultYear?: number } = {},
): { text: string; checks: HistoricalClaimCheck[] } {
  if (!text || typeof text !== "string") {
    return { text: text || "", checks: [] };
  }

  const tolerancePct = options.tolerancePct ?? 5;
  const sorted = (candles || [])
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.t) &&
        Number.isFinite(c.h) &&
        Number.isFinite(c.l) &&
        c.h > 0 &&
        c.l > 0,
    )
    .sort((a, b) => a.t - b.t);

  const defaultYear =
    options.defaultYear ??
    (sorted.length > 0 ? new Date(sorted[sorted.length - 1].t).getUTCFullYear() : new Date().getUTCFullYear());

  const checks: HistoricalClaimCheck[] = [];
  let annotated = text;

  const markIfUnverified = (rawMatch: string, verified: boolean) => {
    if (verified) return;
    if (/\bunverified\b/i.test(rawMatch)) return;
    const escaped = rawMatch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const alreadyTagged = new RegExp(`${escaped}\\s*\\(unverified\\)`, "i");
    if (!alreadyTagged.test(annotated)) {
      annotated = annotated.replace(rawMatch, `${rawMatch} (unverified)`);
    }
  };

  // 1. Month-anchored high/spike/peak or low/collapse/drop claims:
  //    e.g. "spiked to ~$0.137 in Oct 2026", "dropped to $0.025 in Nov 2026"
  const monthClaimRe =
    /\b(spik(?:ed|e)|peak(?:ed)?|high(?:\s+of)?|rall(?:ied|y)|surged?|hit|collapsed?|dropped?|fell|plunged?|low(?:\s+of)?|bottom(?:ed)?)\s+(?:to\s+|at\s+|near\s+)?~?\$([\d,]+(?:\.\d+)?)\s+(?:in|during)\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(\d{4}))?\b/gi;

  for (const m of text.matchAll(monthClaimRe)) {
    const full = m[0];
    const verb = m[1].toLowerCase();
    const claimedPrice = Number(m[2].replace(/,/g, ""));
    const monthKey = parseMonthKey(m[3], m[4], defaultYear);
    if (!Number.isFinite(claimedPrice) || !monthKey) continue;

    const isLow = /^(collaps|drop|fell|plung|low|bottom)/.test(verb);
    const monthBars = sorted.filter((c) => monthKeyFromTs(c.t) === monthKey);

    if (monthBars.length === 0) {
      checks.push({
        claim: full,
        kind: isLow ? "month_low" : "month_high",
        claimed_price: claimedPrice,
        claimed_pct: null,
        claimed_month: monthKey,
        actual_value: null,
        verified: false,
        status: "unverified",
        note: `No daily candle data available for ${monthKey}`,
      });
      markIfUnverified(full, false);
      continue;
    }

    const actual = isLow
      ? Math.min(...monthBars.map((c) => c.l))
      : Math.max(...monthBars.map((c) => c.h));
    const diffPct = ((claimedPrice - actual) / actual) * 100;
    const verified = Math.abs(diffPct) <= tolerancePct;

    checks.push({
      claim: full,
      kind: isLow ? "month_low" : "month_high",
      claimed_price: claimedPrice,
      claimed_pct: null,
      claimed_month: monthKey,
      actual_value: actual,
      verified,
      status: verified ? "verified" : "unverified",
      note: verified
        ? `Verified against ${monthKey} ${isLow ? "low" : "high"} ${fmtPriceCompact(actual)} (${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(1)}%)`
        : `Unverified: actual ${monthKey} ${isLow ? "low" : "high"} was ${fmtPriceCompact(actual)} (claimed ${fmtPriceCompact(claimedPrice)}, ${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(1)}% off)`,
    });
    markIfUnverified(full, verified);
  }

  // 2. Percentage bounce/rally/drop claims with optional target price:
  //    e.g. "155%+ bounce to ~$0.064", "rebounded 155% to $0.064"
  const pctMoveRe =
    /~?(\d+(?:\.\d+)?)%\+?\s+(bounce|rally|rebound|surge|gain|drop|crash|decline|drawdown)(?:\s+(?:to|toward|near)\s+~?\$([\d,]+(?:\.\d+)?))?|\b(bounced|rallied|rebounded|surged|dropped|crashed|fell)\s+~?(\d+(?:\.\d+)?)%\+?(?:\s+(?:to|toward|near)\s+~?\$([\d,]+(?:\.\d+)?))?/gi;

  for (const m of text.matchAll(pctMoveRe)) {
    const full = m[0];
    const pctNum = Number(m[1] || m[5]);
    const verb = (m[2] || m[4] || "").toLowerCase();
    const targetPrice = m[3] || m[6] ? Number((m[3] || m[6]).replace(/,/g, "")) : null;
    if (!Number.isFinite(pctNum)) continue;

    const isDown = /^(drop|crash|declin|drawdown|fell)/.test(verb);

    if (sorted.length < 2) {
      checks.push({
        claim: full,
        kind: "pct_move",
        claimed_price: targetPrice,
        claimed_pct: pctNum,
        claimed_month: null,
        actual_value: null,
        verified: false,
        status: "unverified",
        note: "Insufficient candle history to verify percentage move",
      });
      markIfUnverified(full, false);
      continue;
    }

    // Compute maximum realized trough-to-peak rally % or peak-to-trough drop %
    let maxMovePct = 0;
    let bestTargetReached = false;

    if (!isDown) {
      let runningLow = sorted[0].l;
      for (const bar of sorted) {
        if (bar.l < runningLow) runningLow = bar.l;
        const movePct = ((bar.h - runningLow) / runningLow) * 100;
        if (movePct > maxMovePct) maxMovePct = movePct;
        if (
          targetPrice !== null &&
          bar.h >= targetPrice * (1 - tolerancePct / 100) &&
          runningLow <= targetPrice &&
          ((targetPrice - runningLow) / runningLow) * 100 >= pctNum * (1 - tolerancePct / 100)
        ) {
          bestTargetReached = true;
        }
      }
    } else {
      let runningHigh = sorted[0].h;
      for (const bar of sorted) {
        if (bar.h > runningHigh) runningHigh = bar.h;
        const dropPct = ((runningHigh - bar.l) / runningHigh) * 100;
        if (dropPct > maxMovePct) maxMovePct = dropPct;
        if (
          targetPrice !== null &&
          bar.l <= targetPrice * (1 + tolerancePct / 100) &&
          runningHigh >= targetPrice &&
          ((runningHigh - targetPrice) / runningHigh) * 100 >= pctNum * (1 - tolerancePct / 100)
        ) {
          bestTargetReached = true;
        }
      }
    }

    const pctSupported = maxMovePct >= pctNum * (1 - tolerancePct / 100);
    const verified = pctSupported && (targetPrice === null || bestTargetReached);

    checks.push({
      claim: full,
      kind: "pct_move",
      claimed_price: targetPrice,
      claimed_pct: pctNum,
      claimed_month: null,
      actual_value: Math.round(maxMovePct * 10) / 10,
      verified,
      status: verified ? "verified" : "unverified",
      note: verified
        ? `Verified: candle history supports ${isDown ? "-" : "+"}${maxMovePct.toFixed(1)}% move${targetPrice ? ` reaching ${fmtPriceCompact(targetPrice)}` : ""}`
        : `Unverified: max realized ${isDown ? "drop" : "rally"} in candle window was ${maxMovePct.toFixed(1)}%`,
    });
    markIfUnverified(full, verified);
  }

  // 3. Unanchored range-wide collapse/low or spike/high claims (not already matched with a month)
  const rangeClaimRe =
    /\b(collapsed?|bottom(?:ed)?|low(?:\s+of)?|spik(?:ed|e)|peak(?:ed)?)\s+(?:to\s+|at\s+|near\s+)?~?\$([\d,]+(?:\.\d+)?)(?!\s+(?:in|during)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))/gi;

  for (const m of text.matchAll(rangeClaimRe)) {
    const full = m[0];
    // Skip if already checked as part of a month claim
    if (checks.some((c) => c.claim.includes(full))) continue;
    const verb = m[1].toLowerCase();
    const claimedPrice = Number(m[2].replace(/,/g, ""));
    if (!Number.isFinite(claimedPrice)) continue;

    const isLow = /^(collaps|bottom|low)/.test(verb);
    if (sorted.length === 0) {
      checks.push({
        claim: full,
        kind: isLow ? "range_low" : "range_high",
        claimed_price: claimedPrice,
        claimed_pct: null,
        claimed_month: null,
        actual_value: null,
        verified: false,
        status: "unverified",
        note: "No daily candle data available to verify historical price",
      });
      markIfUnverified(full, false);
      continue;
    }

    const actual = isLow
      ? Math.min(...sorted.map((c) => c.l))
      : Math.max(...sorted.map((c) => c.h));
    const diffPct = ((claimedPrice - actual) / actual) * 100;
    const verified = Math.abs(diffPct) <= tolerancePct;

    checks.push({
      claim: full,
      kind: isLow ? "range_low" : "range_high",
      claimed_price: claimedPrice,
      claimed_pct: null,
      claimed_month: null,
      actual_value: actual,
      verified,
      status: verified ? "verified" : "unverified",
      note: verified
        ? `Verified against window ${isLow ? "low" : "high"} ${fmtPriceCompact(actual)} (${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(1)}%)`
        : `Unverified: actual window ${isLow ? "low" : "high"} was ${fmtPriceCompact(actual)} (claimed ${fmtPriceCompact(claimedPrice)}, ${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(1)}% off)`,
    });
    markIfUnverified(full, verified);
  }

  return { text: annotated, checks };
}

/**
 * Fetch 120 days of daily candles from Hyperliquid for a crypto perp coin
 * (matching the platform's existing Hyperliquid Info API candle source).
 */
export async function fetchHyperliquidDailyCandles(
  symbol: string,
  days = 120,
  fetcher: typeof fetch = fetch,
): Promise<DailyCandle[]> {
  const coin = String(symbol || "")
    .toUpperCase()
    .replace(/^XYZ:/, "")
    .replace(/[-/]?USDT$|[-/]?USDC$|[-/]?USD$|[-/]?PERP$/i, "")
    .trim();
  if (!coin) return [];
  const endTime = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  try {
    const res = await fetcher("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin, interval: "1d", startTime, endTime },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const raw: any = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((c: any) => ({
        t: Number(c.t),
        o: Number(c.o),
        h: Number(c.h),
        l: Number(c.l),
        c: Number(c.c),
      }))
      .filter((c) => Number.isFinite(c.t) && Number.isFinite(c.h) && Number.isFinite(c.l) && c.h > 0 && c.l > 0);
  } catch {
    return [];
  }
}

/**
 * Summarize monthly highs/lows from daily candles for injection into the
 * Chart AI prompt so the model uses exact historical numbers upfront.
 */
export function formatCandleHistoryPromptBlock(symbol: string, candles: DailyCandle[]): string {
  if (!candles || candles.length === 0) return "";
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  const byMonth = new Map<string, { high: number; low: number }>();
  for (const c of sorted) {
    const mk = monthKeyFromTs(c.t);
    const cur = byMonth.get(mk);
    if (!cur) byMonth.set(mk, { high: c.h, low: c.l });
    else {
      if (c.h > cur.high) cur.high = c.h;
      if (c.l < cur.low) cur.low = c.l;
    }
  }
  const lines = Array.from(byMonth.entries())
    .slice(-4)
    .map(([mk, v]) => `  - ${mk}: high ${fmtPriceCompact(v.high)}, low ${fmtPriceCompact(v.low)}`);
  return [
    `VERIFIED DAILY CANDLE HISTORY (${symbol.toUpperCase()}, last ${sorted.length}d — do NOT cite historical highs/lows outside these values):`,
    ...lines,
  ].join("\n");
}
