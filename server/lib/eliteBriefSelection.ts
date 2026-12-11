// Elite Morning Brief 3-idea selection, exact R:R calculation, Chart AI
// conflict disclosure, and mandatory pre-send self-check.
//
// Rules:
// - Always produces 3 trade ideas for Elite when >= 3 real directional signals
//   exist across crypto, equities, FX, and commodities.
// - Uses existing platform signal scores (scoreXyzPerp / compositeScore).
// - Enforces diversity: max 2 per asset class when another class has a
//   qualifying signal.
// - Strong threshold first; fills remaining slots with next-best real signals
//   labeled "weaker conviction" only if fewer than 3 strong signals qualify.
// - Never pads with an idea that has no real signal behind it.
// - Recomputes R:R from exact entry/stop/TP numbers (headline R:R = TP1).
// - Pre-send self-check blocks the Elite send (and logs) if count !== 3 or
//   any idea is missing entry, stop, TP, or R:R (or R:R mismatch > 0.05).

import { computeChartAiLevelMetrics, RR_MISMATCH_TOLERANCE } from "../../shared/chartAiSwingGuards.js";
import { scoreXyzPerp } from "./xyzSignalScoring";
import { buildEngineConflict, formatEngineSignalVerdict } from "./chartAiEngineConflict";
import { fetchHyperliquidDailyCandles } from "./chartAiHistoryVerifier";
import { NON_CRYPTO_ASSETS } from "../config/assets";

export type BriefAssetClass = "crypto" | "equity" | "fx" | "commodity";

export interface EliteSignalCandidate {
  instrument: string;
  assetClass: BriefAssetClass;
  direction: "LONG" | "SHORT";
  entry: number;
  stop: number;
  tp1: number;
  tp2: number;
  conviction: "STRONG" | "MODERATE" | "WEAK";
  signalScore: number; // e.g. 0..100 or long/short score gap mapped onto existing scale
  scoreLabel: string; // e.g. "LONG strong 5/0"
  reasoning: string;
  sessionFlag?: string;
  chartAiDirection?: "LONG" | "SHORT" | null;
}

export interface EliteBriefTradeIdea {
  instrument: string;
  assetClass: BriefAssetClass;
  direction: "LONG" | "SHORT";
  entry: string;
  stop: string;
  tp1: string;
  tp2: string;
  entryNum: number;
  stopNum: number;
  tp1Num: number;
  tp2Num: number;
  rrTp1: number;
  rrTp2: number;
  rrTp1Display: string; // e.g. "1.50 (to TP1)"
  rrTp2Display: string; // e.g. "2.50"
  headlineRrLabel: string; // e.g. "R:R 1.50 (to TP1)"
  conviction: "STRONG" | "MODERATE" | "WEAK";
  weakerConviction: boolean;
  convictionLabel: string; // e.g. "STRONG · 5/0" or "MODERATE · 4/1 (weaker conviction)"
  signalScore: number;
  scoreLabel: string;
  thesis: string;
  reasoning: string;
  sessionFlag?: string;
  conflictLine?: string | null;
  conflictExplanation?: string | null;
}

export interface EliteSelectionOutput {
  ideas: EliteBriefTradeIdea[];
  assetClassesUsed: BriefAssetClass[];
  strongCount: number;
  weakerCount: number;
  rejectedReasons: string[];
}

export interface ElitePreSendCheckResult {
  ok: boolean;
  blocked: boolean;
  reasons: string[];
}

const MAX_PER_CLASS = 2;
const REQUIRED_ELITE_COUNT = 3;

function formatLevel(instrument: string, value: number): string {
  const sym = instrument.toUpperCase().replace(/[^A-Z]/g, "");
  if (/(?:USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD){2}$/.test(sym)) {
    return sym.endsWith("JPY") ? value.toFixed(2) : value.toFixed(4);
  }
  if (value >= 1000) return value.toFixed(2);
  if (value >= 1) return value.toFixed(2);
  if (value >= 0.01) return value.toFixed(5);
  return value.toFixed(6);
}

function isValidDirectionalCandidate(c: EliteSignalCandidate): { ok: boolean; reason?: string } {
  if (!c || !c.instrument) return { ok: false, reason: "missing instrument" };
  if (c.direction !== "LONG" && c.direction !== "SHORT") return { ok: false, reason: `${c.instrument}: no directional signal` };
  if (![c.entry, c.stop, c.tp1, c.tp2].every((v) => Number.isFinite(v) && v > 0)) {
    return { ok: false, reason: `${c.instrument}: missing or non-positive entry/stop/TP` };
  }
  const validGeom =
    c.direction === "LONG"
      ? c.stop < c.entry && c.entry < c.tp1 && c.tp1 < c.tp2
      : c.stop > c.entry && c.entry > c.tp1 && c.tp1 > c.tp2;
  if (!validGeom) return { ok: false, reason: `${c.instrument}: invalid directional geometry` };
  return { ok: true };
}

function toBriefIdea(c: EliteSignalCandidate, weaker: boolean): EliteBriefTradeIdea {
  const metrics = computeChartAiLevelMetrics({
    direction: c.direction.toLowerCase(),
    entry: { price: c.entry },
    stop_loss: c.stop,
    take_profits: [
      { level: 1, price: c.tp1 },
      { level: 2, price: c.tp2 },
    ],
  });

  const rrTp1 = metrics.rr_tp1 ?? 0;
  const rrTp2 = metrics.rr_tp2 ?? 0;
  const headlineRrLabel = `R:R ${rrTp1.toFixed(2)} (to TP1)`;
  const convictionLabel = weaker
    ? `${c.scoreLabel} (weaker conviction)`
    : c.scoreLabel;

  let conflictLine: string | null = null;
  let conflictExplanation: string | null = null;
  if (c.chartAiDirection && c.chartAiDirection !== c.direction) {
    const conflict = buildEngineConflict(c.chartAiDirection, {
      coin: c.instrument,
      direction: c.direction,
      conviction: c.conviction.toLowerCase(),
      longScore: null,
      shortScore: null,
      label: `Signals engine: ${c.scoreLabel}`,
      source: "platform_signals_engine",
    });
    if (conflict?.conflict) {
      conflictLine = conflict.summary;
      conflictExplanation = conflict.explanation;
    }
  }

  return {
    instrument: c.instrument,
    assetClass: c.assetClass,
    direction: c.direction,
    entry: formatLevel(c.instrument, c.entry),
    stop: formatLevel(c.instrument, c.stop),
    tp1: formatLevel(c.instrument, c.tp1),
    tp2: formatLevel(c.instrument, c.tp2),
    entryNum: c.entry,
    stopNum: c.stop,
    tp1Num: c.tp1,
    tp2Num: c.tp2,
    rrTp1,
    rrTp2,
    rrTp1Display: `${rrTp1.toFixed(2)}:1 (to TP1)`,
    rrTp2Display: `${rrTp2.toFixed(2)}:1`,
    headlineRrLabel,
    conviction: c.conviction,
    weakerConviction: weaker,
    convictionLabel,
    signalScore: c.signalScore,
    scoreLabel: c.scoreLabel,
    thesis: c.reasoning,
    reasoning: c.reasoning,
    sessionFlag: c.sessionFlag,
    conflictLine,
    conflictExplanation,
  };
}

/**
 * Select exactly 3 Elite trade ideas across crypto, equities, FX, and
 * commodities using existing platform signal scores, strong-first ordering,
 * max-2-per-class diversity preference, and honest weaker-conviction labeling.
 */
export function selectEliteThreeTradeIdeas(
  candidates: EliteSignalCandidate[],
): EliteSelectionOutput {
  const rejectedReasons: string[] = [];
  const valid: EliteSignalCandidate[] = [];

  for (const c of candidates) {
    const check = isValidDirectionalCandidate(c);
    if (!check.ok) {
      rejectedReasons.push(check.reason || "invalid candidate");
      continue;
    }
    valid.push(c);
  }

  const strongPool = valid
    .filter((c) => c.conviction === "STRONG" || c.signalScore >= 70)
    .sort((a, b) => b.signalScore - a.signalScore);

  const weakerPool = valid
    .filter((c) => !(c.conviction === "STRONG" || c.signalScore >= 70))
    .sort((a, b) => b.signalScore - a.signalScore);

  const picked: Array<{ cand: EliteSignalCandidate; weaker: boolean }> = [];
  const seenInstruments = new Set<string>();
  const classCounts: Record<BriefAssetClass, number> = {
    crypto: 0,
    equity: 0,
    fx: 0,
    commodity: 0,
  };

  const hasOtherClass = (pool: EliteSignalCandidate[], excludedClass: BriefAssetClass) =>
    pool.some(
      (c) =>
        !seenInstruments.has(c.instrument.toUpperCase()) &&
        c.assetClass !== excludedClass &&
        classCounts[c.assetClass] < MAX_PER_CLASS,
    );

  const fillFrom = (pool: EliteSignalCandidate[], weaker: boolean, enforceDiversity: boolean) => {
    for (const cand of pool) {
      if (picked.length >= REQUIRED_ELITE_COUNT) break;
      const key = cand.instrument.toUpperCase();
      if (seenInstruments.has(key)) continue;
      if (
        enforceDiversity &&
        classCounts[cand.assetClass] >= MAX_PER_CLASS &&
        (hasOtherClass(pool, cand.assetClass) || (!weaker && hasOtherClass(weakerPool, cand.assetClass)))
      ) {
        continue;
      }
      picked.push({ cand, weaker });
      seenInstruments.add(key);
      classCounts[cand.assetClass] += 1;
    }
  };

  // Pass 1: strong signals with diversity cap (max 2 per class)
  fillFrom(strongPool, false, true);
  // Pass 2: if < 3 and another class exists in weakerPool, prefer another class?
  // Wait: strong signals ALWAYS beat weaker signals unless diversity caps strongPool at 2
  // AND another strong signal exists in another class. If only one class has strong signals,
  // check if another class has a qualifying signal; otherwise allow 3rd strong before weaker.
  fillFrom(strongPool, false, false);
  // Pass 3: if still < 3, fill remaining slots from weaker-conviction real signals (diverse first)
  fillFrom(weakerPool, true, true);
  fillFrom(weakerPool, true, false);

  const ideas = picked.map(({ cand, weaker }) => toBriefIdea(cand, weaker));
  const assetClassesUsed = Array.from(new Set(ideas.map((i) => i.assetClass)));

  return {
    ideas,
    assetClassesUsed,
    strongCount: picked.filter((p) => !p.weaker).length,
    weakerCount: picked.filter((p) => p.weaker).length,
    rejectedReasons,
  };
}

/**
 * Mandatory pre-send self-check for every Elite email summary.
 * Blocks the send (and logs the failure) if count !== 3 or if any idea is
 * missing entry, stop, TP, or R:R (or displayed R:R differs from recomputed
 * by more than 0.05).
 */
export function verifyEliteBriefBeforeSend(
  tradeIdeas: any[],
  options: { logger?: Pick<Console, "error"> } = {},
): ElitePreSendCheckResult {
  const logger = options.logger ?? console;
  const reasons: string[] = [];

  if (!Array.isArray(tradeIdeas) || tradeIdeas.length !== REQUIRED_ELITE_COUNT) {
    reasons.push(
      `Elite summary must contain exactly ${REQUIRED_ELITE_COUNT} trade ideas (got ${Array.isArray(tradeIdeas) ? tradeIdeas.length : 0})`,
    );
  }

  for (let i = 0; i < (Array.isArray(tradeIdeas) ? tradeIdeas.length : 0); i += 1) {
    const idea = tradeIdeas[i];
    const label = idea?.instrument || idea?.asset || `idea #${i + 1}`;
    const entry = Number(idea?.entryNum ?? idea?.entry);
    const stop = Number(idea?.stopNum ?? idea?.stop);
    const tp1 = Number(idea?.tp1Num ?? idea?.tp1);
    const displayedRr = Number(idea?.rrTp1 ?? idea?.riskReward);

    if (!Number.isFinite(entry) || entry <= 0) reasons.push(`${label}: missing valid entry`);
    if (!Number.isFinite(stop) || stop <= 0) reasons.push(`${label}: missing valid stop`);
    if (!Number.isFinite(tp1) || tp1 <= 0) reasons.push(`${label}: missing valid TP1`);
    if (!Number.isFinite(displayedRr) || displayedRr <= 0) {
      reasons.push(`${label}: missing valid R:R`);
    } else if (Number.isFinite(entry) && Number.isFinite(stop) && Number.isFinite(tp1)) {
      const risk = Math.abs(stop - entry);
      if (risk <= 0) {
        reasons.push(`${label}: zero stop distance`);
      } else {
        const expectedRr = Math.abs(tp1 - entry) / risk;
        if (Math.abs(displayedRr - expectedRr) > RR_MISMATCH_TOLERANCE) {
          reasons.push(
            `${label}: displayed R:R ${displayedRr.toFixed(2)} differs from recomputed ${expectedRr.toFixed(2)} (> ${RR_MISMATCH_TOLERANCE})`,
          );
        }
      }
    }
  }

  if (reasons.length > 0) {
    if (logger && typeof logger.error === "function") {
      logger.error(`[daily-brief] ELITE_SEND_BLOCKED reasons=${reasons.join("; ")}`);
    }
    return { ok: false, blocked: true, reasons };
  }

  return { ok: true, blocked: false, reasons: [] };
}

async function fetchYahooDailyCandles(yahooSym: string): Promise<Array<{ t: number; h: number; l: number; c: number }>> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=6mo&interval=1d`;
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return [];
    const j: any = await r.json();
    const res = j?.chart?.result?.[0];
    const ts: number[] = res?.timestamp || [];
    const q = res?.indicators?.quote?.[0] || {};
    const out: Array<{ t: number; h: number; l: number; c: number }> = [];
    for (let i = 0; i < ts.length; i += 1) {
      const h = Number(q.high?.[i]);
      const l = Number(q.low?.[i]);
      const c = Number(q.close?.[i]);
      if (Number.isFinite(ts[i]) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) {
        out.push({ t: ts[i] * 1000, h, l, c });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function computeAtr14(candles: Array<{ h: number; l: number; c: number }>): number | null {
  if (candles.length < 15) return null;
  let sum = 0;
  for (let i = candles.length - 14; i < candles.length; i += 1) {
    const cur = candles[i];
    const prevC = candles[i - 1].c;
    const tr = Math.max(cur.h - cur.l, Math.abs(cur.h - prevC), Math.abs(cur.l - prevC));
    sum += tr;
  }
  return sum / 14;
}

function candidateFromScoredCandles(
  instrument: string,
  assetClass: BriefAssetClass,
  candles: Array<{ t: number; h: number; l: number; c: number }>,
  fundingRate: number | null = null,
  chartAiDirection: "LONG" | "SHORT" | null = null,
): EliteSignalCandidate | null {
  if (candles.length < 51) return null;
  const latest = candles[candles.length - 1].c;
  const atr = computeAtr14(candles);
  if (!Number.isFinite(latest) || latest <= 0 || !atr || atr <= 0) return null;

  const row = scoreXyzPerp({
    coin: instrument,
    markPrice: latest,
    fundingRate,
    openInterest: null,
    candles: candles.map((c) => ({ t: c.t, c: c.c })),
  });

  if (row.signal !== "LONG" && row.signal !== "SHORT") return null;

  const stopDist = atr * 1.5;
  const tp1Dist = atr * 2.25; // 1.50 R:R to TP1
  const tp2Dist = atr * 3.75; // 2.50 R:R to TP2

  const entry = latest;
  const stop = row.signal === "LONG" ? entry - stopDist : entry + stopDist;
  const tp1 = row.signal === "LONG" ? entry + tp1Dist : entry - tp1Dist;
  const tp2 = row.signal === "LONG" ? entry + tp2Dist : entry - tp2Dist;
  if (stop <= 0 || tp1 <= 0 || tp2 <= 0) return null;

  const verdict = formatEngineSignalVerdict(row, "platform_signals_engine");
  const gap = Math.abs((row.longScore ?? 0) - (row.shortScore ?? 0));
  const conviction = row.conviction || "WEAK";
  const signalScore =
    conviction === "STRONG" ? 75 + gap * 4 : conviction === "MODERATE" ? 55 + gap * 3 : 40 + gap * 2;

  const ret7 = row.return7d != null ? `${row.return7d >= 0 ? "+" : ""}${row.return7d.toFixed(1)}% 7d` : null;
  const ret30 = row.return30d != null ? `${row.return30d >= 0 ? "+" : ""}${row.return30d.toFixed(1)}% 30d` : null;
  const rsiTxt = row.rsi14 != null ? `RSI ${row.rsi14.toFixed(1)}` : null;
  const reasoning = [
    `${instrument} daily trend/momentum engine scores ${verdict.label.replace(/^Signals engine:\s*/, "")}`,
    [rsiTxt, ret7, ret30].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join(" — ") + ".";

  return {
    instrument,
    assetClass,
    direction: row.signal,
    entry,
    stop,
    tp1,
    tp2,
    conviction,
    signalScore,
    scoreLabel: verdict.label.replace(/^Signals engine:\s*/, ""),
    reasoning,
    chartAiDirection,
  };
}

/**
 * Gather live scored candidates across all 4 asset classes (crypto, equities,
 * commodities, FX) using existing Hyperliquid + Yahoo daily candles and the
 * platform's existing scoreXyzPerp signals engine.
 */
export async function buildLiveCrossAssetBriefCandidates(
  options: { chartAiDirections?: Record<string, "LONG" | "SHORT"> } = {},
): Promise<EliteSignalCandidate[]> {
  const chartDirs = options.chartAiDirections || {};
  const cryptoCoins = ["BTC", "ETH", "SOL", "XRP", "DOGE", "HYPE", "LINK", "AVAX", "ADA", "LTC", "STRK", "SUI"];

  // Fetch Hyperliquid funding metadata once
  let fundingMap = new Map<string, number>();
  try {
    const r = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const [meta, ctxs]: any = await r.json();
      if (Array.isArray(meta?.universe) && Array.isArray(ctxs)) {
        meta.universe.forEach((u: any, i: number) => {
          const f = Number(ctxs[i]?.funding);
          if (Number.isFinite(f)) fundingMap.set(String(u.name).toUpperCase(), f);
        });
      }
    }
  } catch { /* proceed without funding */ }

  const cryptoTasks = cryptoCoins.map(async (coin) => {
    const candles = await fetchHyperliquidDailyCandles(coin, 95);
    return candidateFromScoredCandles(
      coin,
      "crypto",
      candles,
      fundingMap.get(coin) ?? null,
      chartDirs[coin] ?? null,
    );
  });

  const nonCryptoDefs: Array<{ yahoo: string; display: string; cls: BriefAssetClass }> = [
    ...NON_CRYPTO_ASSETS.equities.map((a) => ({ yahoo: a.symbol, display: a.display, cls: "equity" as const })),
    ...NON_CRYPTO_ASSETS.commodities.map((a) => ({ yahoo: a.symbol, display: a.display, cls: "commodity" as const })),
    ...NON_CRYPTO_ASSETS.forex.map((a) => ({ yahoo: a.symbol, display: a.display, cls: "fx" as const })),
  ];

  const nonCryptoTasks = nonCryptoDefs.map(async (def) => {
    const candles = await fetchYahooDailyCandles(def.yahoo);
    return candidateFromScoredCandles(
      def.display,
      def.cls,
      candles,
      null,
      chartDirs[def.display] ?? null,
    );
  });

  const all = await Promise.all([...cryptoTasks, ...nonCryptoTasks]);
  return all.filter((c): c is EliteSignalCandidate => c !== null);
}
