// Platform signals-engine conflict detector for Chart AI.
//
// Evaluates the platform's own signals engine verdict for the same coin
// (via Hyperliquid daily candles + metaAndAssetCtxs scored with scoreXyzPerp)
// and surfaces an explicit conflict block whenever Chart AI's direction
// disagrees with the signals engine.

import { scoreXyzPerp, type XyzSignalRow } from "./xyzSignalScoring";
import { normalizeCryptoSymbol } from "./chartAiTokenUnlocks";
import type { DailyCandle } from "./chartAiHistoryVerifier";

export interface EngineSignalVerdict {
  coin: string;
  direction: "LONG" | "SHORT" | "NEUTRAL" | "NO_DATA";
  conviction: string | null; // e.g. "strong", "moderate", "weak"
  longScore: number | null;
  shortScore: number | null;
  label: string; // e.g. "Signals engine: LONG strong 5/0"
  source: string;
}

export interface EngineConflictResult {
  conflict: boolean;
  engine_label: string;
  engine_direction: string;
  engine_conviction: string | null;
  engine_score: string | null;
  chart_direction: string;
  summary: string;
  explanation: string | null;
  source: string;
}

export function formatEngineSignalVerdict(row: XyzSignalRow, source = "hyperliquid_daily_engine"): EngineSignalVerdict {
  const convictionLower = row.conviction ? row.conviction.toLowerCase() : null;
  const scorePart =
    row.longScore != null && row.shortScore != null
      ? `${row.longScore}/${row.shortScore}`
      : null;
  const parts = [row.signal, convictionLower, scorePart].filter(Boolean).join(" ");
  return {
    coin: row.coin,
    direction: row.signal,
    conviction: convictionLower,
    longScore: row.longScore,
    shortScore: row.shortScore,
    label: `Signals engine: ${parts}`,
    source,
  };
}

/**
 * Compare Chart AI's direction against the platform's signals engine verdict.
 * When they disagree (LONG vs SHORT), returns both directions + a plain-language
 * explanation of why the two systems differ (trend/momentum score vs structure + catalyst).
 */
export function buildEngineConflict(
  chartDirection: string,
  engine: EngineSignalVerdict | null,
): EngineConflictResult | null {
  if (!engine || engine.direction === "NO_DATA") return null;
  const chartDir = String(chartDirection || "").toUpperCase();
  if (chartDir !== "LONG" && chartDir !== "SHORT") return null;

  const engineDir = engine.direction;
  const conflict =
    (chartDir === "LONG" && engineDir === "SHORT") ||
    (chartDir === "SHORT" && engineDir === "LONG");

  const scoreStr =
    engine.longScore != null && engine.shortScore != null
      ? `${engine.longScore}/${engine.shortScore}`
      : null;

  const summary = conflict
    ? `${engine.label} vs Chart AI: ${chartDir}`
    : `${engine.label} (aligned with Chart AI: ${chartDir})`;

  const explanation = conflict
    ? `Difference: the signals engine scores daily trend and momentum (moving averages, RSI, 7d/30d returns, and funding), while Chart AI weighs chart price structure and upcoming catalysts.`
    : null;

  return {
    conflict,
    engine_label: engine.label,
    engine_direction: engineDir,
    engine_conviction: engine.conviction,
    engine_score: scoreStr,
    chart_direction: chartDir,
    summary,
    explanation,
    source: engine.source,
  };
}

/**
 * Compute the live platform signals-engine verdict for a crypto coin using
 * Hyperliquid's daily candles and funding/OI metadata.
 */
export async function fetchPlatformEngineSignal(
  symbol: string,
  options: { candles?: DailyCandle[]; fetcher?: typeof fetch } = {},
): Promise<EngineSignalVerdict | null> {
  const coin = normalizeCryptoSymbol(symbol);
  if (!coin) return null;
  const doFetch = options.fetcher ?? fetch;

  try {
    const endTime = Date.now();
    const startTime = endTime - 90 * 24 * 60 * 60 * 1000;

    const [candlesRaw, metaRaw] = await Promise.all([
      options.candles && options.candles.length >= 51
        ? Promise.resolve(options.candles)
        : doFetch("https://api.hyperliquid.xyz/info", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: "candleSnapshot",
              req: { coin, interval: "1d", startTime, endTime },
            }),
            signal: AbortSignal.timeout(8000),
          }).then((r) => (r.ok ? r.json() : [])),
      doFetch("https://api.hyperliquid.xyz/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "metaAndAssetCtxs" }),
        signal: AbortSignal.timeout(8000),
      }).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (!Array.isArray(candlesRaw) || candlesRaw.length === 0) return null;

    let markPrice: number | null = null;
    let fundingRate: number | null = null;
    let openInterest: number | null = null;

    if (Array.isArray(metaRaw) && Array.isArray(metaRaw[0]?.universe) && Array.isArray(metaRaw[1])) {
      const idx = metaRaw[0].universe.findIndex(
        (u: any) => String(u?.name || "").toUpperCase() === coin,
      );
      if (idx >= 0 && metaRaw[1][idx]) {
        const ctx = metaRaw[1][idx];
        markPrice = Number.isFinite(Number(ctx.markPx)) ? Number(ctx.markPx) : null;
        fundingRate = Number.isFinite(Number(ctx.funding)) ? Number(ctx.funding) : null;
        openInterest = Number.isFinite(Number(ctx.openInterest)) ? Number(ctx.openInterest) : null;
      }
    }

    const row = scoreXyzPerp({
      coin,
      markPrice,
      fundingRate,
      openInterest,
      candles: candlesRaw.map((c: any) => ({ t: Number(c.t), c: Number(c.c) })),
    });

    if (row.signal === "NO_DATA") return null;
    return formatEngineSignalVerdict(row, "hyperliquid_daily_engine");
  } catch {
    return null;
  }
}
