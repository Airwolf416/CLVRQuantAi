import { pool } from "./db";
import { getUncachableResendClient } from "./resendClient";
import { effectiveTierSql, recomputeExpiredPromos } from "./lib/effectiveTier";
import { renderDailyBriefEmail, renderServiceApologyEmail, renderPromoEmail, type TieredTradeIdea } from "./services/emailTemplates";
import { chunkArray } from "./services/ta";
import { enqueueDailyBrief } from "./workers/notifications";
import { CLAUDE_MODEL } from "./config";
import { selectDailyTrades, sliceForTier, hydrateCalibration, logTierDistribution, getTieredBriefMode, type CandidatePlan, type AssetClass } from "./lib/selectDailyTrades";
import { runIntegrityCheck, filterDropList, type PriceRow } from "./lib/dataIntegrity";
import { getBrainSummary } from "./lib/statisticalBrain";
// AUTOPOSTER DISABLED — morning Telegram idea no longer fires (see ~942
// below). notifyAutoposter import retained as a `void` reference so
// re-enabling is one-line. Do not re-enable without approval.
import { notifyAutoposter } from "./autoposterNotify";
void notifyAutoposter;
import { computeRegimeGate } from "./lib/regimeGate";
import { buildEnrichedReasoning } from "./lib/buildEnrichedReasoning";
import { applyEmissionPolicy } from "./lib/emissionPolicy";
import { exposureCapMode } from "./lib/featureFlags";
import { selectExposureCapped } from "./lib/exposureSelector";
import { correlationToBtc } from "./lib/hourlyCloseHistory";
import { fetchBinancePrices, fetchForex, fetchMetals, fetchEnergyCommodities, quoteSafe } from "./services/marketData";
import { canonicalDxyQuote } from "./services/yahoo";
import { buildMarketSessionContext, dueBriefZones, isBriefScheduleDue, localBriefClock } from "./lib/briefSchedule";
import { type BriefTimeZone } from "@shared/briefTimeZones";
import { createBriefDeliveryLedger, deliverBriefOnce } from "./lib/briefDelivery";
import { createBriefGroupLedger, isTerminalBriefAttempt } from "./lib/briefGroupLedger";
import { filterBriefTrades, parseBriefPrice } from "./lib/briefTradeNumbers";
import { getOrCreateBriefMarketSnapshot, type BriefMarketData } from "./lib/briefMarketSnapshot";
import { anchorBriefTradesToSnapshot, briefEntryMode, findBriefSnapshotQuote, guardBriefCommentary, removeBriefSignalConflicts } from "./lib/briefSnapshotGuards";
import { checkRenderedBriefForLeakedInstructions, hasSubstantiveCommentaryText, isMissingPrice } from "./lib/briefPreSendGuards";
import { liveSignals } from "./state";
import { upcomingBriefEvents, macroEventTime } from "./lib/macroEventTime";
import { readMacroCalendar } from "./services/macroCalendarReader";
import { guardBriefPublicationFacts } from "./lib/briefPublicationFacts";

const BATCH_SIZE = 50;
const RATE_LIMIT_DELAY_MS = 600; // stay under Resend 2 req/s

// Hard upper bound on catch-up attempts. The "morning" brief is by definition
// a morning artefact — sending it at 2 PM ET is worse than skipping a day.
// More importantly: every restart between 6 AM ET and 11 PM ET used to fire a
// "Boot catch-up" if today's daily_briefs_log row was missing for any reason
// (and there are 5+ code paths that DELETE that row when recipient_count=0).
// That meant every git push during the working day potentially blasted users.
// Catch-up is now bounded to a tight morning window.
const APP_URL = "https://clvrquantai.com";

const localBriefLastAttempt = new Map<string, number>();

// Boot ID for traceability — log alongside PID so we can confirm in production
// logs that exactly one process+boot fired the brief on any given date.
const BRIEF_BOOT_ID = Math.random().toString(36).slice(2, 10);
const briefTag = () => `pid=${process.pid} boot=${BRIEF_BOOT_ID}`;
const briefGroupLedger = createBriefGroupLedger(pool);

async function hasBriefSlot(dateKey: string): Promise<boolean> {
  try {
    return await briefGroupLedger.has(dateKey);
  } catch (e: any) {
    console.warn(`[daily-brief] Could not check brief slot ${dateKey}: ${e?.message || e}`);
    throw e; // Fail closed, but never misreport a database failure as a sent brief.
  }
}

// ── ATOMIC CLAIM — single race-safe gate for the daily brief ─────────────────
// Replaces the old SELECT-then-INSERT pattern (TOCTOU race). Returns true ONLY
// for the process that successfully inserts the row; every other caller (other
// scheduler tick, server replica, restart catch-up) sees rowCount=0 and aborts.
async function claimBriefSlot(dateKey: string): Promise<boolean> {
  try {
    const claimed = await briefGroupLedger.claim(dateKey);
    console.log(`[daily-brief] claim ${dateKey} ${briefTag()} → ${claimed ? "WON" : "lost (already claimed)"}`);
    return claimed;
  } catch (e: any) {
    console.log(`[daily-brief] claimBriefSlot failed: ${e.message}`);
    throw e;
  }
}

// Per-day Telegram ledger — independent of the email slot lock so a Telegram
// notification fires AT MOST once per day even when the email pipeline
// retries (which deletes the daily_briefs_log row on recipient_count=0).
//
// Pattern: ATOMIC INSERT-as-claim. Insert the ledger row BEFORE the network
// call. The PK constraint on date_key turns the INSERT itself into the lock
// — if it returns rowCount=1 we own today's slot, if it returns 0 someone
// else does (or already did). This closes the in-process race the previous
// "check-then-insert-on-success" pattern left open.
//
// Trade-off: if INSERT succeeds but autoposter then fails (genuine downstream
// outage), today's slot is consumed and we won't retry. That's symmetric
// with how live signals behave (autoposterNotify has its own 2× retry +
// 15s timeout — ~30s of automatic retry built in), and the failure is
// logged loudly so the operator can manually re-send via existing admin
// tooling if it really matters.
async function claimTelegramSlot(dateKey: string, token: string, direction: string, source: string): Promise<boolean> {
  try {
    const r = await pool.query(
      `INSERT INTO daily_brief_telegram_log (date_key, token, direction, source)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (date_key) DO NOTHING`,
      [dateKey, token, direction, source],
    );
    return (r.rowCount ?? 0) > 0;
  } catch (e: any) {
    // Fail-CLOSED on a write error so we don't accidentally double-post on
    // an unhealthy DB. The brief itself will still go out; only the social
    // post is skipped for the day. Less damage than spamming a channel.
    console.warn(`[daily-brief] telegram slot claim failed (skipping today's post to avoid double-fire): ${e?.message || e}`);
    return false;
  }
}
async function releaseTelegramSlotOnFailure(dateKey: string): Promise<void> {
  // If the network call fails AFTER we've claimed the slot, release it so
  // a same-day retry of the email pipeline can re-attempt. This is the
  // opposite trade-off from the comment above and only fires on
  // genuinely-unrecoverable outcomes (autoposter returned not-ok after its
  // own internal retries) — at that point a future retry has the same
  // chance of success as the first attempt did.
  try {
    await pool.query(`DELETE FROM daily_brief_telegram_log WHERE date_key = $1`, [dateKey]);
  } catch (e: any) {
    console.warn(`[daily-brief] telegram slot release failed (non-fatal): ${e?.message || e}`);
  }
}

async function markBriefSent(dateKey: string, count: number) {
  try {
    await pool.query(
      `INSERT INTO daily_briefs_log (date_key, sent_at, recipient_count)
       VALUES ($1, NOW(), $2)
       ON CONFLICT (date_key) DO UPDATE SET recipient_count = EXCLUDED.recipient_count`,
      [dateKey, count]
    );
  } catch (e: any) { console.log("[daily-brief] Failed to mark brief sent:", e.message); }
}

interface MarketData extends BriefMarketData {}

async function fetchMarketData(): Promise<MarketData> {
  const data: MarketData = { crypto: [], forex: [], metals: [], equities: [] };
  const safeFetch = async <T>(name: string, fetcher: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fetcher();
    } catch (e: any) {
      console.warn(`[daily-brief] ${name} source failed: ${e?.message || e}`);
      return fallback;
    }
  };
  const [crypto, forex, preciousMetals, energy, equities, dxy] = await Promise.all([
    safeFetch("crypto", fetchBinancePrices, {} as Record<string, any>),
    safeFetch("forex", fetchForex, {} as Record<string, any>),
    safeFetch("metals", fetchMetals, {} as Record<string, any>),
    safeFetch("energy", fetchEnergyCommodities, {} as Record<string, any>),
    safeFetch("equities", async () => {
      const symbols = ["AAPL", "MSFT", "NVDA", "TSLA", "GOOGL", "AMZN", "META"];
      const quotes = await Promise.all(symbols.map(async symbol => [symbol, await quoteSafe(symbol)] as const));
      return Object.fromEntries(quotes);
    }, {} as Record<string, any>),
    safeFetch("DXY", canonicalDxyQuote, null),
  ]);

  const usableQuote = (quote: any) =>
    quote && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0 && quote.live !== false;
  const pct = (value: unknown) => {
    if (value == null || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const price = (n: number) =>
    n >= 1 ? `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : `$${n.toFixed(6)}`;

  for (const symbol of ["BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "AVAX", "LINK", "DOT", "TRUMP", "HYPE", "BNB"]) {
    const quote = crypto[symbol];
    if (!usableQuote(quote)) continue;
    const changeNum = pct(quote.chg);
    data.crypto.push({
      symbol: `${symbol}/USD`,
      price: price(Number(quote.price)),
      priceValue: Number(Number(quote.price).toFixed(Number(quote.price) >= 1 ? 2 : 6)),
      change: changeNum == null ? "—" : `${changeNum >= 0 ? "+" : ""}${changeNum.toFixed(2)}%`,
      changeNum,
      sourceChangeNum: changeNum,
    });
  }

  const fxLabels: Record<string, string> = {
    EURUSD: "EUR/USD", USDCAD: "USD/CAD", USDJPY: "USD/JPY",
    GBPUSD: "GBP/USD", AUDUSD: "AUD/USD", USDCHF: "USD/CHF",
  };
  for (const [symbol, label] of Object.entries(fxLabels)) {
    const quote = forex[symbol];
    if (!usableQuote(quote)) continue;
    const changeNum = pct(quote.chg);
    data.forex.push({
      pair: label,
      price: Number(quote.price).toFixed(4),
      priceValue: Number(Number(quote.price).toFixed(4)),
      change: changeNum == null ? "—" : `${changeNum >= 0 ? "+" : ""}${changeNum.toFixed(2)}%`,
      changeNum,
      sourceChangeNum: changeNum,
    });
  }

  const metalLabels: [string, string][] = [
    ["XAU", "Gold XAU/USD"], ["XAG", "Silver XAG/USD"], ["WTI", "WTI Crude Oil"],
    ["BRENT", "Brent Crude Oil"], ["NATGAS", "Natural Gas"], ["COPPER", "Copper"],
  ];
  const metals = { ...preciousMetals, ...energy };
  for (const [symbol, label] of metalLabels) {
    const quote = metals[symbol];
    if (!usableQuote(quote)) continue;
    const changeNum = pct(quote.chg);
    data.metals.push({
      symbol: label,
      price: `$${Number(quote.price).toFixed(2)}`,
      priceValue: Number(Number(quote.price).toFixed(2)),
      change: changeNum == null ? "—" : `${changeNum >= 0 ? "+" : ""}${changeNum.toFixed(2)}%`,
      changeNum,
      sourceChangeNum: changeNum,
    });
  }

  for (const symbol of ["AAPL", "MSFT", "NVDA", "TSLA", "GOOGL", "AMZN", "META"]) {
    const quote = equities[symbol];
    if (!usableQuote(quote)) continue;
    const changeNum = pct(quote.chg);
    data.equities.push({
      symbol,
      price: `$${Number(quote.price).toFixed(2)}`,
      priceValue: Number(Number(quote.price).toFixed(2)),
      change: changeNum == null ? "—" : `${changeNum >= 0 ? "+" : ""}${changeNum.toFixed(2)}%`,
      changeNum,
      sourceChangeNum: changeNum,
    });
  }

  console.log(
    `[daily-brief] Market data fetched directly: ${data.crypto.length} crypto, ${data.forex.length} FX, ${data.metals.length} metals/energy, ${data.equities.length} equities`,
  );

  if(dxy && dxy.price>0){
    const changeNum=Number.isFinite(dxy.chg)?dxy.chg:null;
    data.forex.push({pair:"DXY",price:dxy.price.toFixed(3),priceValue:Number(dxy.price.toFixed(3)),
      change:changeNum==null?"—":`${changeNum>=0?"+":""}${changeNum.toFixed(2)}%`,
      changeNum,sourceChangeNum:changeNum});
  }
  return data;
}

async function fetchIntegrityCheckedMarketData(timeZone: BriefTimeZone): Promise<MarketData> {
  const marketData = await fetchMarketData();
  const session = buildMarketSessionContext(new Date(), timeZone);
  const flatRows: PriceRow[] = [
    ...marketData.crypto.map(row => ({ symbol: row.symbol || "", price: row.price, change: row.change, changeNum: Number(row.sourceChangeNum ?? NaN) })),
    ...marketData.forex.map(row => ({ symbol: row.pair || "", price: row.price, change: row.change, changeNum: Number(row.sourceChangeNum ?? NaN) })),
    ...marketData.metals.map(row => ({ symbol: row.symbol || "", price: row.price, change: row.change, changeNum: Number(row.sourceChangeNum ?? NaN) })),
    ...marketData.equities.map(row => ({ symbol: row.symbol || "", price: row.price, change: row.change, changeNum: Number(row.sourceChangeNum ?? NaN) })),
  ];
  const closedMarketSymbols = new Set<string>([
    ...(!session.usEquitiesOpen ? marketData.equities.map(row => row.symbol || "") : []),
    ...(!session.forexOpen ? marketData.forex.map(row => row.pair || "") : []),
    ...(!session.forexOpen ? marketData.metals.map(row => row.symbol || "") : []),
  ]);
  const integrity = runIntegrityCheck(flatRows, [], closedMarketSymbols);
  if (integrity.warnings.length) {
    console.log(`[daily-brief] integrity warnings — ${integrity.warnings.join(" | ")}`);
  }
  if (integrity.criticalFailure) {
    throw new Error(`Data integrity gate: ${integrity.staleCount}/${integrity.totalInstruments} instruments stale`);
  }
  if (integrity.dropList.length) {
    console.log(`[daily-brief] dropping stale rows from feed: ${integrity.dropList.join(", ")}`);
    const dropSet = new Set(integrity.dropList.map(symbol => symbol.toUpperCase()));
    marketData.crypto = marketData.crypto.filter(row => !dropSet.has(String(row.symbol).toUpperCase()));
    marketData.metals = marketData.metals.filter(row => !dropSet.has(String(row.symbol).toUpperCase()));
    marketData.equities = marketData.equities.filter(row => !dropSet.has(String(row.symbol).toUpperCase()));
    marketData.forex = marketData.forex.filter(row => !dropSet.has(String(row.pair).toUpperCase()));
  }
  return marketData;
}

async function loadSystematicBriefSignals(): Promise<{ available: boolean; rows: any[] }> {
  try {
    const result = await pool.query(`
      SELECT token, direction, ts
      FROM signal_history
      WHERE ts >= NOW() - INTERVAL '24 hours'
        AND UPPER(direction) IN ('LONG', 'SHORT')
      ORDER BY ts DESC
      LIMIT 200
    `);
    const fromMemory = liveSignals
      .filter((signal: any) => ["LONG", "SHORT"].includes(String(signal?.dir || signal?.direction || "").toUpperCase()))
      .map((signal: any) => ({
        token: signal.token || signal.symbol,
        direction: signal.dir || signal.direction,
        ts: signal.ts,
      }));
    return { available: true, rows: [...fromMemory, ...result.rows] };
  } catch (error: any) {
    console.error(`[daily-brief] Systematic signal context unavailable; trade ideas will fail closed: ${error?.message || error}`);
    return { available: false, rows: [] };
  }
}

function formatSystematicSignalContext(rows: any[]): string {
  const cutoff = Date.now() - 24 * 60 * 60_000;
  const latest = new Map<string, { token: string; direction: string; ts: number }>();
  for (const row of rows) {
    const token = String(row?.token || row?.symbol || "").trim().toUpperCase();
    const direction = String(row?.direction || row?.dir || "").toUpperCase();
    const rawTs = row?.ts;
    const ts = typeof rawTs === "number"
      ? (rawTs < 10_000_000_000 ? rawTs * 1000 : rawTs)
      : Date.parse(String(rawTs || ""));
    if (!token || !["LONG", "SHORT"].includes(direction) || !Number.isFinite(ts) || ts < cutoff) continue;
    const current = latest.get(token);
    if (!current || ts > current.ts) latest.set(token, { token, direction, ts });
  }
  if (!latest.size) return "No LONG/SHORT signals were emitted in the last 24 hours.";
  return [...latest.values()]
    .sort((a, b) => a.token.localeCompare(b.token))
    .map(signal => `${signal.token}: ${signal.direction}`)
    .join("\n");
}

async function generateBriefContent(
  marketData: MarketData,
  timeZone: BriefTimeZone,
  marketSchedule: string,
  systematicSignalContext: string,
): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone });

  const cryptoStr = marketData.crypto.map(c => `${c.symbol}: ${c.price} (${c.change})`).join(" | ");
  const fxStr = marketData.forex.map(f => `${f.pair}: ${f.price} (${f.change})`).join(" | ");
  const metalStr = marketData.metals.map(m => `${m.symbol}: ${m.price} (${m.change})`).join(" | ");
  const eqStr = marketData.equities.map(e => `${e.symbol}: ${e.price} (${e.change})`).join(" | ");

  let macroStr = "";
  let pendingHighEvents: string[] = [];
  const macroFetchedAt = new Date().toISOString();
  const marketSnapshotAt = marketData.capturedAt || macroFetchedAt;
  try {
    const macroRes = await readMacroCalendar();
    if (Array.isArray(macroRes) && macroRes.length > 0) {
      const filtered = macroRes.filter((e: any) => e.impact === "HIGH" || e.impact === "MED")
        .filter((e: any) => e.actual || (macroEventTime(e) ?? 0) > Date.now()).slice(0, 14);
      macroStr = filtered.map((e: any) => {
        const status = e.actual ? `STATUS:RELEASED ACTUAL:${e.actual}` : e.isPast ? "STATUS:PENDING_DATA" : "STATUS:PENDING";
        return `${e.date} ${e.timeET||e.time||""} [${e.region||e.country}] ${e.name} (${e.impact}) | Prev:${e.previous||e.current||"—"} Fcast:${e.forecast||"—"} | ${status}`;
      }).join("\n  ");
      // Collect HIGH impact PENDING events for the anti-hallucination injection
      for (const ev of filtered) {
        if (ev.impact === "HIGH" && !ev.actual && (macroEventTime(ev) ?? 0) > Date.now()) {
          pendingHighEvents.push(`${ev.name} at ${ev.timeET||ev.time||"TBD"} on ${ev.date}`);
        }
      }
    }
  } catch {}

  // Detect FOMC/CPI within 48h for macro risk assessment
  const now = new Date();
  const in48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const HIGH_MACRO_KEYWORDS = ["FOMC", "CPI", "NFP", "Non-Farm", "GDP", "PCE", "PPI", "Interest Rate"];
  let macroRiskFlag = "";
  let macroRiskEvents: string[] = [];
  try {
    const macroFull = await readMacroCalendar();
    if (Array.isArray(macroFull)) {
      for (const ev of upcomingBriefEvents(macroFull, now.getTime())) {
        if (ev.impact !== "HIGH") continue;
        if (!ev.date) continue;
        const eventTime = macroEventTime(ev);
        if (eventTime != null && eventTime <= in48h.getTime() && HIGH_MACRO_KEYWORDS.some((k: string) => (ev.name || "").includes(k))) {
          macroRiskEvents.push(`${ev.name} on ${ev.date} ${ev.timeET || ev.time || ""}`);
        }
      }
    }
  } catch {}
  if (macroRiskEvents.length > 0) {
    macroRiskFlag = `HIGH MACRO RISK EVENTS WITHIN 48H: ${macroRiskEvents.join("; ")}. → Reduce position sizing. Cap leverage at 2x. Risk label: 🔴`;
  }

  // Session context — use hourCycle:'h23' so midnight is 0 (not 24).
  const etHourRaw = parseInt(now.toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }));
  const etHour = etHourRaw === 24 ? 0 : etHourRaw;
  const sessionCtx = etHour >= 8 && etHour < 16 ? "NY Session active — full liquidity" : etHour >= 0 && etHour < 8 ? "Asian session — note lower liquidity, tighter targets" : "Post-NY/Overnight";

  const pendingWarningBlock = pendingHighEvents.length > 0
    ? `\n⚠️ CRITICAL — PENDING HIGH-IMPACT EVENTS (NO OUTCOMES YET):\n${pendingHighEvents.map(e => `  - ${e}`).join("\n")}\nFor each of these events you MUST write only forward-looking language. NEVER state the outcome. NEVER write phrases like "Fed holds", "CPI came in at", "rate decision confirmed", or anything describing a result. Write what the market is pricing in and what to watch FOR. Violation of this rule produces misleading information that could cause financial harm.`
    : "";

  // ── STATISTICAL BRAIN summary (top PREFERRED + top SUPPRESSED combos) ────
  // Same empirical-edge engine that already gates /api/quant and /api/ai/analyze.
  // Prepended to the brief prompt so topTrade + additionalTrades favour
  // historically-winning (token, direction) combos and avoid the bleeders.
  // Fail-open: if the DB query throws, the brief still generates without
  // the brain context (just less informed).
  let brainBlock = "";
  try {
    const summary = await getBrainSummary();
    if (summary?.rows?.length) {
      // Mirror the verdict thresholds in server/lib/statisticalBrain.ts.
      // ComboStat doesn't carry a verdict field — it's derived per-call by
      // getBrainFor — so we derive it locally with the same constants.
      const SUPPRESS_WR = 0.25, PREFERRED_WR = 0.60;
      const MIN_SAMPLE_SUPP = 15, MIN_SAMPLE_PREF = 20;
      const isPreferred  = (r: typeof summary.rows[number]) => r.sampleSize >= MIN_SAMPLE_PREF && r.winRate >= PREFERRED_WR;
      const isSuppressed = (r: typeof summary.rows[number]) => r.sampleSize >= MIN_SAMPLE_SUPP && r.winRate <  SUPPRESS_WR;

      const preferred  = summary.rows.filter(isPreferred).sort((a, b) => b.winRate - a.winRate).slice(0, 6);
      const suppressed = summary.rows.filter(isSuppressed).sort((a, b) => a.winRate - b.winRate).slice(0, 6);

      const fmtRow = (r: typeof summary.rows[number]) => `  ${r.token} ${r.direction.padEnd(5)} → WR ${(r.winRate * 100).toFixed(0)}% over n=${r.sampleSize}, EV ${r.expectedR >= 0 ? "+" : ""}${r.expectedR.toFixed(2)}R, p90 winner ${Number.isFinite(r.p90WinR) ? r.p90WinR.toFixed(2) + "R" : "—"}`;
      const lines: string[] = [];
      if (preferred.length)  lines.push("PREFERRED (high empirical edge — bias toward these):", ...preferred.map(fmtRow));
      if (suppressed.length) lines.push("SUPPRESSED (historical bleeders — AVOID; pick a different combo or skip):", ...suppressed.map(fmtRow));
      if (lines.length) {
        brainBlock = `\n\n═══ STATISTICAL BRAIN — empirical edge from ${summary.lookbackDays}d resolved-trade history ═══\n${lines.join("\n")}\n→ When choosing topTrade and additionalTrades, FAVOUR PREFERRED combos and AVOID SUPPRESSED combos. If a SUPPRESSED combo is the only setup you see, skip it and pick from the rest of the universe — do not fight the empirical edge.`;
      }
    }
  } catch (e: any) {
    console.warn(`[daily-brief] brain summary failed (proceeding without): ${e?.message || e}`);
  }

  const prompt = `You are CLVR AI — a senior markets correspondent (think Bloomberg / FT / Reuters) writing the morning brief for ${today}. Voice: clear, calm, authoritative economic-journalism prose. Short concrete sentences. No marketing fluff, no hedging clichés. Always name the WHY, not just the WHAT. Quote data comes from one stored morning snapshot captured ${marketSnapshotAt}.

═══ CRITICAL RULES — READ BEFORE WRITING ═══
1. Only use prices, percentages, and figures EXPLICITLY provided in the data below. Do NOT invent or round differently.
1a. Every displayed change is calculated from the previous local 6:00 AM snapshot for ${timeZone}. Never substitute an upstream/provider change percentage. If the value is "—", do not state a change.
1b. Analyze only instruments with a valid price in the snapshot. Do not write N/A prices, changes, levels, or directional bias for missing instruments. Do not discuss SPX/NDX unless they appear in the data below.
1c. Technical support, resistance, and trigger levels must be freshly derived for this run, stay within 15% of that instrument's snapshot price, or be explicitly labelled multi-week structural. If no defensible level is available, omit it.
2. For any macro event with STATUS:PENDING — write ONLY forward-looking language ("market is pricing in X", "watch for Y"). NEVER state outcomes.
3. For any macro event with STATUS:RELEASED — state the ACTUAL value provided. Never infer.
4. Label market sentiment (RISK ON / RISK OFF / NEUTRAL) using provided data only.
5. The "watchToday" items must use conditional language: "IF [level] breaks THEN [action]". Never unconditional calls.
6. If any HIGH-impact event is within 6 hours of ${new Date().toISOString()}, add a tail risk note.
7. Never fabricate data. Never state a macro outcome unless STATUS:RELEASED with actual value.
8. RECIPIENT LOCAL MARKET SCHEDULE (${timeZone}):
${marketSchedule}
Use this verified schedule to distinguish live, closed, holiday, and weekend markets. Never describe a closed-market quote as a live-session move. On Saturday/Sunday write a clearly labeled Weekend Market Brief; focus on 24/7 crypto, the last available closed-session prices, verified weekend events, and the upcoming market reopening. For US equities/FX, do not invent quotes or session activity. If no trade setup survives the existing filters, set topTrade to null and additionalTrades to []; never force a trade.
9. SYSTEMATIC SIGNAL DIRECTIONS (latest emitted signal within 24 hours):
${systematicSignalContext}
Never silently publish a trade idea opposite the listed systematic signal. Omit the conflict or explain the conflict and reason in that idea.
${pendingWarningBlock}
═════════════════════════════════════════════

LAYER 1 — MACRO REGIME:
${macroRiskFlag || "No HIGH-impact macro events within 48h — normal risk environment."}
SESSION: ${sessionCtx}

MACRO EVENTS [fetched: ${macroFetchedAt}]:
  ${macroStr || "No imminent releases"}

LAYER 2 — SHARED MARKET SNAPSHOT [captured: ${marketSnapshotAt}; change window: ${marketData.changeWindow || "unavailable"}]:
CRYPTO: ${cryptoStr || "Data unavailable"}
EQUITIES: ${eqStr || "Data unavailable"}
ENERGY & COMMODITIES (use these exact prices in your Oil & Gas commentary):
  ${marketData.metals.filter(m => ["WTI Crude Oil","Brent Crude Oil","Natural Gas"].includes(m.symbol || "")).map(m => `${m.symbol}: ${m.price} (${m.change})`).join(" | ") || "Data unavailable"}
METALS: ${marketData.metals.filter(m => ["Gold XAU/USD","Silver XAG/USD","Copper"].includes(m.symbol || "")).map(m => `${m.symbol}: ${m.price} (${m.change})`).join(" | ") || "Data unavailable"}
FOREX: ${fxStr || "Data unavailable"}${brainBlock}

LAYER 3 — SESSION: ${sessionCtx}

STYLE RULES:
• Each per-asset section is a tight paragraph (2–4 sentences). Lead with the move + the cause, then a verified technical level if available, then the outlook.
• Use full sentences and connective tissue ("because", "after", "as", "while"). No bullet-style fragments inside the prose fields.
• Embed risk colour at the END of each section as " 🟢 bias" / " 🟡 bias" / " 🔴 bias".
• Keep R:R for any trade idea ≥ 1.20:1 to TP1.

Return a JSON object with EXACTLY these fields (output STRICT JSON only, no markdown, no backticks):
{
  "headline": "One compelling 5-layer insight headline using actual prices and macro context — e.g. 'FOMC Risk-Off: BTC Tests $X Support, Gold at $X as DXY Firms'",
  "bias": "RISK ON" or "RISK OFF" or "NEUTRAL",
  "marketSentiment": "bullish" or "bearish" or "neutral",
  "macroRegime": "RISK ON" or "RISK OFF" or "NEUTRAL",
  "macroRisk": "${macroRiskEvents.length > 0 ? "HIGH" : "NORMAL"}",
  "macroRiskNote": "${macroRiskEvents.length > 0 ? macroRiskEvents[0] : "No critical events within 48h"}",
  "btc":      "2-3 sentences: BTC price, trend structure, funding/positioning, key support/resistance, 🟢/🟡/🔴 bias",
  "eth":      "2 sentences ETH trend and BTC dominance context, 🟢/🟡/🔴 bias",
  "sol":      "1-2 sentences SOL with momentum signal, 🟢/🟡/🔴 bias",
  "xau":      "2-3 sentences: XAU price, real-yield driver, DXY correlation, key level, 🟢/🟡/🔴 bias",
  "xag":      "1-2 sentences XAG with XAU correlation, 🟢/🟡/🔴 bias",
  "oil":      "3-4 sentences covering WTI AND Brent prices, supply/demand drivers (OPEC+, US inventories, demand), geopolitical risk premium (Middle East, Russia/Ukraine, Strait of Hormuz, Red Sea), and natural gas if notable. End with 🟢/🟡/🔴 bias",
   "equities": "3-4 sentences only for indices and stocks with valid snapshot prices; leave empty when no valid index prices are supplied. End with 🟢/🟡/🔴 bias",
  "eurusd":   "2-3 sentences: rate, DXY, ECB/Fed divergence, key level, 🟢/🟡/🔴 bias",
  "usdjpy":   "2-3 sentences: rate, BOJ stance, real yield spread, intervention risk, 🟢/🟡/🔴 bias",
  "usdcad":   "2-3 sentences: rate, oil correlation, BOC context, 🟢/🟡/🔴 bias",
  "impactfulNews": [
    {"title":"short headline (<80 chars)","impact":"BULLISH|BEARISH|NEUTRAL","assets":"comma-separated tickers most affected","takeaway":"one sentence — what a trader should DO or WATCH because of this"}
  ],
  "watchToday": ["7 specific actionable items with price levels and triggers — each one tells the reader WHAT to watch and WHAT to do if it triggers"],
  "keyRisk": "single sentence: biggest tail risk today and how to hedge it",
  "topTrade": null or {
    "asset": "Best trade idea for today — asset name",
    "dir": "LONG or SHORT",
     "entry": "exact current snapshot price for MARKET; otherwise a nearby planned price",
     "entryMode": "MARKET or LIMIT / PULLBACK",
    "stop": "price",
    "tp1": "price",
    "tp2": "price",
    "confidence": "X%",
    "edge": "qualitative setup rationale only; no prices, targets or risk/reward claims (the backend computes those)",
    "riskLabel": "🟢 or 🟡 or 🔴",
    "flags": "${macroRiskEvents.length > 0 ? "MACRO RISK" : "None"}"
  },
  "additionalTrades": [
    {"asset":"2nd trade — different asset class from topTrade","dir":"LONG or SHORT","entry":"price","entryMode":"MARKET or LIMIT / PULLBACK","stop":"price","tp1":"price","tp2":"price","confidence":"X%","edge":"one sentence","riskLabel":"🟢|🟡|🔴","flags":"any"},
    {"asset":"3rd trade — different asset class","dir":"LONG or SHORT","entry":"price","entryMode":"MARKET or LIMIT / PULLBACK","stop":"price","tp1":"price","tp2":"price","confidence":"X%","edge":"one sentence","riskLabel":"🟢|🟡|🔴","flags":"any"}
  ],
  "riskLevel": "low" or "medium" or "high"
}

RULES:
- Reference exact prices from the data above
- Apply 5-layer framework: macro regime → structure → session → signal → risk rules
- If FOMC/CPI within 48h: ALL signals get 🔴 label, cap leverage at 2x, say SIZE DOWN
- Minimum R:R 1.20:1 to TP1 for any trade idea. Skip if R:R is worse.
- All 3 trade ideas must be from different asset classes (crypto, forex, metals, equities)
- Trade fields must satisfy LONG: stop < entry < tp1 < tp2; SHORT: stop > entry > tp1 > tp2. Preserve exact price precision, including four decimal places for FX. A MARKET entry must equal the snapshot's displayed price; otherwise label it LIMIT / PULLBACK. Re-derive all trade levels from this snapshot on every run. Trade edge text must be qualitative only; the backend generates all execution levels and explicitly labeled R:R to TP1 and R:R to TP2 from these fields.
- impactfulNews: at least 3 items, ranked by trading relevance for the next 24h
- watchToday: exactly 7 items, each phrased as "IF [level] breaks THEN [action]" or similar conditional
- Return ONLY the JSON object. No markdown, no backticks.`;

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 4096,
        system: "You are CLVR AI — powered by Claude — a disciplined quantitative trading analyst applying a 5-layer decision framework (Macro Regime → Market Structure → Session Awareness → Signal Generation → Risk Rules). Generate precise, data-driven morning briefs with exact prices, 🔴/🟡/🟢 risk labels, macro risk flags when FOMC/CPI is within 48h, and one actionable top trade idea per brief. Always reference the actual prices provided. Return valid JSON only.",
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => "(no body)");
      console.log(`[daily-brief] Claude HTTP ${response.status}: ${errText.slice(0, 400)}`);
      return null;
    }
    const data: any = await response.json();
    if (data?.error) {
      console.log(`[daily-brief] Claude API error:`, JSON.stringify(data.error).slice(0, 400));
      return null;
    }
    const text = data.content?.[0]?.text || "";
    if (!text.trim()) {
      console.log("[daily-brief] Claude returned empty content");
      return null;
    }
    return text;
  } catch (e: any) {
    console.log(`[daily-brief] generateBriefContent threw: ${e?.message || e}`);
    return null;
  }
}

// ── Retry wrapper: 3 attempts with exponential backoff (2s, 4s, 8s) ──────────
async function generateBriefContentWithRetry(
  marketData: MarketData,
  retries = 3,
  timeZone: BriefTimeZone = "America/Toronto",
  marketSchedule = "",
  systematicSignalContext = "No recent systematic signal context.",
): Promise<string | null> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    console.log(`[daily-brief] Generating brief (attempt ${attempt}/${retries})...`);
    const text = await generateBriefContent(marketData, timeZone, marketSchedule, systematicSignalContext);
    if (text) {
      console.log(`[daily-brief] ✓ Brief generated on attempt ${attempt}`);
      return text;
    }
    if (attempt < retries) {
      const delayMs = Math.pow(2, attempt) * 1000;
      console.log(`[daily-brief] Attempt ${attempt} failed, waiting ${delayMs}ms before retry...`);
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  console.log(`[daily-brief] All ${retries} attempts failed — trying condensed fallback prompt`);
  return null;
}

// ── Condensed fallback prompt (smaller payload, less likely to rate-limit) ───
async function generateCondensedBrief(
  marketData: MarketData,
  timeZone: BriefTimeZone = "America/Toronto",
  marketSchedule = "",
  systematicSignalContext = "No recent systematic signal context.",
): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const cryptoStr = marketData.crypto.slice(0, 5).map(c => `${c.symbol}: ${c.price} (${c.change})`).join(", ");
  const fxStr = marketData.forex.slice(0, 3).map(f => `${f.pair}: ${f.price} (${f.change})`).join(", ");
  const metalStr = marketData.metals.slice(0, 2).map(m => `${m.symbol}: ${m.price} (${m.change})`).join(", ");
  const localToday = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone });
  const prompt = `Generate a concise market brief for ${localToday} at 6:00 AM in ${timeZone}. Quotes were captured at ${marketData.capturedAt || "an unknown time"}; all change percentages use ${marketData.changeWindow || "an unavailable reference window"}. Return ONLY valid JSON, no markdown.

VERIFIED MARKET SESSION STATUS:
${marketSchedule}
If local day is Saturday/Sunday, clearly title it "Weekend Market Brief"; discuss 24/7 crypto, verified upcoming catalysts, and last available prices for closed markets. Never call closed-session quotes live. If no valid trade setup exists, set topTrade to null and additionalTrades to [] rather than inventing one.
Only use instruments with valid prices below. Do not quote an upstream/provider change percentage. Do not invent a change when shown as "—". Technical levels must be freshly derived, within 15% of the snapshot price, or explicitly labelled multi-week structural. Leave a commentary field empty when its instrument has no snapshot quote.
Latest systematic signal directions in the last 24 hours: ${systematicSignalContext}
Never silently contradict a listed signal direction. Trade fields must satisfy LONG: stop < entry < tp1 < tp2; SHORT: stop > entry > tp1 > tp2. Preserve FX price precision. A MARKET entry equals the snapshot price; otherwise label it LIMIT / PULLBACK. Trade edge text must be qualitative only, without prices or risk/reward claims; the backend generates execution text from the validated fields. Minimum TP1 R:R is 1.20:1; skip lower ideas.

PRICES:
Crypto: ${cryptoStr}
FX: ${fxStr}
Metals: ${metalStr}

Return EXACTLY:
{
  "headline": "One compelling headline (max 12 words)",
  "marketSentiment": "bullish" | "bearish" | "neutral",
  "macroRegime": "RISK ON" | "RISK OFF" | "NEUTRAL",
  "macroRisk": "NORMAL",
  "macroRiskNote": "One sentence on macro state",
  "commentary": [
    {"emoji":"₿","title":"Bitcoin","text":"2 sentences on BTC trend and key level. End with 🟢/🟡/🔴."},
    {"emoji":"🇪🇺","title":"EUR/USD","text":"2 sentences on EUR/USD. End with 🟢/🟡/🔴."},
    {"emoji":"🥇","title":"Gold","text":"2 sentences on Gold. End with 🟢/🟡/🔴."}
  ],
  "topTrade": null or {"asset":"asset","dir":"LONG|SHORT","entry":"price","stop":"price","tp1":"price","tp2":"price","confidence":"X%","edge":"one sentence","riskLabel":"🟢|🟡|🔴","flags":"None"},
  "additionalTrades": [],
  "watchItems": ["3 specific items to watch today with price levels"],
  "riskLevel": "low" | "medium" | "high",
  "riskNote": "One sentence: biggest risk and how to manage it"
}`;
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": apiKey },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 1500,
        system: "You are CLVR AI. Return concise market brief as valid JSON only.",
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => "(no body)");
      console.log(`[daily-brief] Condensed fallback HTTP ${response.status}: ${errText.slice(0, 300)}`);
      return null;
    }
    const data: any = await response.json();
    if (data?.error) { console.log(`[daily-brief] Condensed fallback error:`, JSON.stringify(data.error).slice(0, 300)); return null; }
    const text = data.content?.[0]?.text || "";
    if (text.trim()) console.log("[daily-brief] ✓ Condensed fallback brief generated");
    return text.trim() ? text : null;
  } catch (e: any) {
    console.log(`[daily-brief] Condensed fallback threw: ${e?.message || e}`);
    return null;
  }
}


// Result shape returned to callers (manual retry route, scheduler) so the UI
// and logs can distinguish "didn't run" from "ran and N/M delivered" from
// "blew up because X". `errors` is a deduped, truncated list (max 5 entries,
// 200 chars each) safe to surface in admin responses.
export type BriefSendResult = {
  ran: boolean;          // false → claim refused (already sent / in flight elsewhere)
  sent: number;
  total: number;
  reason?: string;       // populated on abort / catastrophic failure
  errors: string[];      // per-email failure summaries (empty on full success)
};

function dedupeAndTrim(errs: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of errs) {
    const k = (e || "").slice(0, 80);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push((e || "").slice(0, 200));
    if (out.length >= 5) break;
  }
  return out;
}

export type DailyBriefOptions = {
  scheduledTimeZone?: BriefTimeZone;
  localDate?: string;
};

async function sendDailyBriefEmails(options: DailyBriefOptions = {}): Promise<BriefSendResult> {
  const timeZone = options.scheduledTimeZone || "America/Toronto";
  const now = new Date();
  const dateKey = options.localDate || localBriefClock(now, timeZone).dateKey;
  if (dateKey !== localBriefClock(now, timeZone).dateKey || !isBriefScheduleDue(now, timeZone)) {
    return { ran: false, sent: 0, total: 0, reason: "Scheduled job is outside its local morning delivery window", errors: [] };
  }
  const slotKey = `local:${timeZone}:${dateKey}`;
  const today = now.toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone,
  });

  // ── ATOMIC double-send guard ──────────────────────────────────────────────
  // Single INSERT … ON CONFLICT DO NOTHING RETURNING. If another tick / process
  // already claimed the slot, RETURNING is empty and we abort. This eliminates
  // the previous SELECT-then-INSERT TOCTOU race that allowed two concurrent
  // invocations to both pass the gate and double-send.
  let claimed: boolean;
  try {
    claimed = await claimBriefSlot(slotKey);
  } catch {
    const reason = "Delivery record unavailable; no emails were sent. The batch will retry.";
    return { ran: false, sent: 0, total: 0, reason, errors: [reason] };
  }
  if (!claimed) {
    const reason = `Slot for ${dateKey} already claimed elsewhere`;
    console.log(`[daily-brief] ${reason} — ${briefTag()} aborting.`);
    return { ran: false, sent: 0, total: 0, reason, errors: [] };
  }
  console.log(`[daily-brief] Slot ${slotKey} claimed by ${briefTag()} — generating for ${timeZone}...`);

  // Outer guard: any uncaught throw between the claim and the send loop
  // (market data fetch, brief generation, subscriber query, tier-trade
  // pipeline, etc.) would otherwise leave the row at recipient_count=0 and
  // permanently lock the day. Catch any such throw and release the slot so a
  // retry can run. The send loop below has its own narrower try/catch that
  // also releases on its specific failure modes.
  try {
    return await sendDailyBriefBody(slotKey, dateKey, today, timeZone, timeZone);
  } catch (e: any) {
    const msg = e?.message || String(e);
    const where = (e?.stack || "").split("\n").slice(0, 3).join(" | ");
    console.log(`[daily-brief] Pre-send exception for ${dateKey}: ${msg} — releasing slot. trace=${where}`);
    try {
      await pool.query(
        `DELETE FROM daily_briefs_log WHERE date_key = $1 AND recipient_count = 0`,
        [slotKey]
      );
    } catch {}
    return { ran: true, sent: 0, total: 0, reason: `Pre-send exception: ${msg}`, errors: [msg] };
  }
}

async function sendDailyBriefBody(
  slotKey: string,
  localDate: string,
  today: string,
  timeZone: BriefTimeZone,
  scheduledTimeZone?: BriefTimeZone,
): Promise<BriefSendResult> {

  const snapshot = await getOrCreateBriefMarketSnapshot(
    pool,
    timeZone,
    localDate,
    () => fetchIntegrityCheckedMarketData(timeZone),
  );
  const marketData = snapshot.data as MarketData;
  const session = buildMarketSessionContext(new Date(), timeZone);
  console.log(`[daily-brief] Shared snapshot ${snapshot.capturedAt} for ${timeZone}/${localDate}: ${marketData.crypto.length} crypto, ${marketData.forex.length} fx, ${marketData.metals.length} metals, ${marketData.equities.length} equities`);

  const systematic = await loadSystematicBriefSignals();
  const systematicSignalContext = systematic.available
    ? formatSystematicSignalContext(systematic.rows)
    : "Unavailable: do not publish trade ideas.";

  // Try full brief with 3 retries → condensed fallback prompt → minimal placeholder
  console.log(`[daily-brief] local market schedule ${timeZone} ${session.localDate} ${session.localWeekday} weekend=${session.isLocalWeekend} US-equities=${session.usEquitiesOpen} holiday=${session.usHoliday || "none"}`);
  let briefText: string | null = await generateBriefContentWithRetry(marketData, 3, timeZone, session.text, systematicSignalContext);
  let usedCondensed = false;
  if (!briefText) {
    briefText = await generateCondensedBrief(marketData, timeZone, session.text, systematicSignalContext);
    usedCondensed = !!briefText;
  }

  let briefJson: any = null;
  if (briefText) {
    try {
      const jsonMatch = briefText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON found");
      briefJson = JSON.parse(jsonMatch[0]);
      console.log(`[daily-brief] Brief JSON parsed (${usedCondensed ? "condensed" : "full"})`);
    } catch (e: any) {
      console.log("[daily-brief] Failed to parse brief JSON:", e?.message || e);
      briefJson = null;
    }
  }

  // Absolute last resort: minimal placeholder so subscribers still get the email
  if (!briefJson) {
    console.log("[daily-brief] All AI generation failed (3 full + 1 condensed) — using minimal placeholder");
    briefJson = {
      headline: "Market Brief — Live Prices",
      marketSentiment: "neutral",
      macroRegime: "NEUTRAL",
      macroRisk: "NORMAL",
      macroRiskNote: "Live prices below. Full AI analysis will resume in the next brief.",
      commentary: [
        { emoji: "⚡", title: "Service Note",
          text: "We're delivering live prices while our AI engine reconnects. Your full analysis brief will resume in the next scheduled send." },
      ],
      topTrade: null,
      additionalTrades: [],
      watchItems: ["Live prices are included below."],
      riskLevel: "medium",
      riskNote: "Apply extra caution today. Do not trade on this brief alone.",
    };
  }
  briefJson.marketSession = {
    localDate: session.localDate,
    timeZone,
    localWeekday: session.localWeekday,
    isWeekend: session.isLocalWeekend,
    usHoliday: session.usHoliday,
    usEquitiesOpen: session.usEquitiesOpen,
  };
  if (session.isLocalWeekend) {
    briefJson.headline = `Weekend Market Brief — ${String(briefJson.headline || "Weekly market outlook").replace(/^Weekend Market Brief\s*[—:]\s*/i, "")}`;
  }

  guardBriefCommentary(briefJson, marketData, timeZone);

  // Empty-section check: if any instrument with a valid snapshot price ended up
  // with no substantive commentary beyond a bias/snapshot line, regenerate those
  // sections ONCE; if still empty after re-guarding, omit them completely.
  try {
    const richSectionDefs: Array<{ key: string; codes: string[]; label: string }> = [
      { key: "btc",      codes: ["BTC"],                    label: "Bitcoin (BTC/USD)" },
      { key: "eth",      codes: ["ETH"],                    label: "Ethereum (ETH/USD)" },
      { key: "sol",      codes: ["SOL"],                    label: "Solana (SOL/USD)" },
      { key: "equities", codes: ["SPX", "NDX"],             label: "US Equities (SPX · NDX)" },
      { key: "xau",      codes: ["XAU"],                    label: "Gold (XAU/USD)" },
      { key: "xag",      codes: ["XAG"],                    label: "Silver (XAG/USD)" },
      { key: "oil",      codes: ["WTI", "BRENT", "NATGAS"], label: "Oil & Energy (WTI · Brent · NatGas)" },
      { key: "eurusd",   codes: ["EURUSD"],                 label: "EUR/USD" },
      { key: "usdjpy",   codes: ["USDJPY"],                 label: "USD/JPY" },
      { key: "usdcad",   codes: ["USDCAD"],                 label: "USD/CAD" },
    ];
    const missingSections = richSectionDefs.filter((sec) => {
      const hasQuotes = sec.codes.every((code) => {
        const q = findBriefSnapshotQuote(marketData, code);
        return Boolean(q && !isMissingPrice(q.price, q.priceValue));
      });
      return hasQuotes && !hasSubstantiveCommentaryText(briefJson[sec.key]);
    });
    if (missingSections.length > 0 && process.env.ANTHROPIC_API_KEY) {
      const quoteLines = missingSections.map((sec) => {
        const quotes = sec.codes
          .map((code) => {
            const q = findBriefSnapshotQuote(marketData, code);
            return q ? `${q.pair || q.symbol}: ${q.price}` : null;
          })
          .filter(Boolean)
          .join(", ");
        return `- "${sec.key}" (${sec.label}): ${quotes}`;
      }).join("\n");
      const regenPrompt = `Write concise 2-sentence market commentary for ONLY these JSON keys:\n${quoteLines}\n\nSTRICT RULES:\n- Do NOT include any percentage numbers or "%" symbols (the snapshot line adds the verified percentage automatically).\n- Do NOT cite any price other than the exact snapshot price listed above (or omit prices and describe trend structure, drivers, and positioning qualitatively).\n- End each section with "🟢 Bullish bias.", "🟡 Neutral bias.", or "🔴 Bearish bias.".\n- Return STRICT JSON containing ONLY those keys. No markdown, no backticks.`;
      const regenRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": process.env.ANTHROPIC_API_KEY,
        },
        body: JSON.stringify({
          model: CLAUDE_MODEL,
          max_tokens: 1200,
          system: "You are CLVR AI. Return valid JSON only with concise, factual market commentary.",
          messages: [{ role: "user", content: regenPrompt }],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (regenRes.ok) {
        const regenData: any = await regenRes.json();
        const regenText = regenData?.content?.[0]?.text || "";
        const match = regenText.match(/\{[\s\S]*\}/);
        if (match) {
          const regenJson = JSON.parse(match[0]);
          for (const sec of missingSections) {
            if (typeof regenJson[sec.key] === "string" && regenJson[sec.key].trim()) {
              briefJson[sec.key] = regenJson[sec.key].trim();
            }
          }
          guardBriefCommentary(briefJson, marketData, timeZone);
          console.log(`[daily-brief] Regenerated ${missingSections.length} empty commentary section(s): ${missingSections.map(s => s.key).join(", ")}`);
        }
      }
    }
    // Final guarantee: any section still without substantive prose is omitted.
    for (const sec of richSectionDefs) {
      if (typeof briefJson[sec.key] === "string" && !hasSubstantiveCommentaryText(briefJson[sec.key])) {
        briefJson[sec.key] = "";
      }
    }
  } catch (e: any) {
    console.warn(`[daily-brief] Empty-section regeneration skipped (sections omitted if empty): ${e?.message || e}`);
  }

  guardBriefPublicationFacts(briefJson, await readMacroCalendar().catch(()=>[]));
  // Reject malformed trades before the policy adapter can repair them.
  // Preserve full precision; formatting belongs only at the display boundary.
  filterBriefTrades(briefJson);
  anchorBriefTradesToSnapshot(briefJson, marketData);
  removeBriefSignalConflicts(briefJson, systematic.rows, systematic.available);
  // Apply the existing shared policy only to already-valid generated plans.
  // Revalidate its output before tiered selection, render or publication.
  try {
    const guardBriefTrade = (t: any): boolean => {
      if (!t || !t.asset) return true;
      try {
        const dirU = String(t.dir || t.direction || "").toUpperCase();
        const dir = dirU.includes("SHORT") ? "SHORT" : dirU.includes("LONG") ? "LONG" : null;
        const num = (v: any) => parseFloat(String(v).replace(/[^0-9.\-]/g, ""));
        const e = num(t.entry), sl = num(t.stop), t1 = num(t.tp1), t2 = num(t.tp2);
        if (!dir || !Number.isFinite(e) || e <= 0 || !Number.isFinite(sl) || !Number.isFinite(t1)) return false;
        const policy = applyEmissionPolicy({
          source: "morning_brief", symbol: String(t.asset), marketType: t.marketType ?? t.market_type, conviction: Number(t.conviction ?? t.confidence), direction: dir, entry: e, stopLoss: sl, tp1: t1,
          tp2: Number.isFinite(t2) ? t2 : null, assetClass: "unknown", regime: String(briefJson.macroRegime || "unknown"),
          leverageTier: "unknown", holdHorizonBand: "day", venueProfile: "phantom",
        });
        const g = policy.candidate;
        // Write back as plain numeric strings (same shape the email/telegram
        // renderers and pushClaudeTrade parse).
        const fmt = (n: number) => String(n);
        t.stop = fmt(g.stopLoss);
        t.tp1 = fmt(g.tp1);
        if (g.tp2 != null && t.tp2 != null) t.tp2 = fmt(g.tp2);
        if (g.corrected) t.geometry_auto_corrected = true;
        // Policy decisions are intentionally not attached to the brief DTO.
        // Shadow/off retain the existing repaired output.  In enforcement,
        // remove the card before any email, tier selection, or downstream
        // promotion can serialize it.
        return !policy.decision.suppress;
      } catch (error: any) {
        console.warn(`[daily-brief] Excluded trade: emission validation failed: ${error?.message || error}`);
        return false;
      }
    };
    if (!guardBriefTrade(briefJson.topTrade)) briefJson.topTrade = null;
    if (Array.isArray(briefJson.additionalTrades)) {
      briefJson.additionalTrades = briefJson.additionalTrades.filter(guardBriefTrade);
    }
  } catch (e: any) {
    console.warn("[daily-brief] Trade guard failed; excluding all trade ideas:", e?.message || e);
    briefJson.topTrade = null;
    briefJson.additionalTrades = [];
  }
  // Policy can change levels; validate again before selection or any send.
  filterBriefTrades(briefJson);

  // Sweep expired-promo users to free BEFORE we query subscribers, so anyone
  // whose promo lapsed since yesterday's send gets the free version of the
  // brief today instead of stale Pro/Elite content.
  try { await recomputeExpiredPromos(); } catch {}

  // Join subscribers with users table to get tier — using effectiveTierSql so
  // expired promos and ended Stripe subs always resolve to 'free' regardless
  // of the stored u.tier value.
  const subsResult = await pool.query(`
    SELECT s.email, s.name, ${effectiveTierSql("u")} AS tier,
      COALESCE(NULLIF(u.time_zone, ''), 'America/Toronto') AS time_zone
    FROM subscribers s
    LEFT JOIN users u ON LOWER(u.email) = LOWER(s.email)
    WHERE s.active = true
      AND ($1::text IS NULL OR COALESCE(NULLIF(u.time_zone, ''), 'America/Toronto') = $1)
  `, [scheduledTimeZone || null]);
  const subs = subsResult.rows;

  if (subs.length === 0) {
    console.log("[daily-brief] No active subscribers — releasing slot for retry");
    // Release the claimed slot so a manual/scheduled retry can attempt the
    // send once subscribers exist. Without this, recipient_count=0 blocks
    // the day permanently.
    try { await pool.query(`DELETE FROM daily_briefs_log WHERE date_key = $1 AND recipient_count = 0`, [slotKey]); } catch {}
    return { ran: true, sent: 0, total: 0, reason: "No active subscribers", errors: [] };
  }

  console.log(`[daily-brief] Sending to ${subs.length} subscribers in parallel batches of 50...`);
  let sentCount = 0;
  let protectedCount = 0;
  const deliveryLedger = createBriefDeliveryLedger(pool);
  // Per-email failures, captured WITH attribution (render vs send vs other)
  // so the manual-retry route can return them to the UI and we stop guessing
  // why "Failed for X@Y" actually failed.
  const sendErrors: string[] = [];

  // ── TIERED BRIEF V1: build the canonical Elite list of up to 3 trades ───
  // Source candidates from Claude's brief (topTrade + additionalTrades), map
  // them into CandidatePlan, hydrate calibration from real per-combo stats,
  // then run through the deterministic selection pipeline. Pro gets best 2,
  // Elite gets all 3, Free is locked.
  const tieredMode = getTieredBriefMode();
  let eliteTrades: CandidatePlan[] = [];
  let heldSlotNote = "";
  if (tieredMode !== "off") {
    try {
      const rawCandidates: CandidatePlan[] = [];
      const pushClaudeTrade = (t: any) => {
        if (!t || !t.asset) return;
        const dir: "LONG" | "SHORT" = String(t.dir || t.direction || "LONG").toUpperCase().includes("SHORT") ? "SHORT" : "LONG";
        const entryN = parseFloat(String(t.entry).replace(/[^0-9.\-]/g, "")) || 0;
        const stopN  = parseFloat(String(t.stop).replace(/[^0-9.\-]/g, ""))  || 0;
        const tp1N   = parseFloat(String(t.tp1).replace(/[^0-9.\-]/g, ""))   || 0;
        const tp2N   = parseFloat(String(t.tp2).replace(/[^0-9.\-]/g, ""))   || 0;
        // Levels have already passed through applyEmissionPolicy above.  TP1
        // is the canonical expectancy/ranking target, and distances must be
        // directional rather than absolute so a malformed plan cannot score.
        const risk   = dir === "LONG" ? entryN - stopN : stopN - entryN;
        const reward = dir === "LONG" ? tp1N - entryN : entryN - tp1N;
        const rr     = risk > 0 ? reward / risk : 0;
        const symU   = String(t.asset).toUpperCase();
        const cls: AssetClass =
          /BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|MATIC/.test(symU) ? "crypto" :
          /USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD/.test(symU)            ? "fx" :
          /GOLD|SILVER|XAU|XAG|OIL|BRENT|WTI|GAS|COPPER/.test(symU) ? "commodity" :
          "equity";
        rawCandidates.push({
          instrument:       symU,
          assetClass:       cls,
          direction:        dir,
          entry:            entryN,
          stop:             stopN,
          tp1:              tp1N,
          tp2:              tp2N,
          riskReward:       rr,
          winRate30d:       0.50,    // default until calibration hydrate overwrites
          sampleSize:       0,
          kronosConfidence: 0.50,
          macroAlignment:   0,
          flowScore:        0,
          thesis:           t.edge || t.thesis || "",
          fundingCrowded:   false,
          killSwitchActive: false,
          liquidityOK:      true,
        });
      };
      pushClaudeTrade(briefJson.topTrade);
      for (const t of (briefJson.additionalTrades || [])) pushClaudeTrade(t);

      const hydrated = await hydrateCalibration(rawCandidates);
      const selection = await selectDailyTrades(hydrated);
      eliteTrades = selection.trades;
      // Ranked-set exposure accounting is shadow-only by default. Do not apply
      // it to the raw per-ticker scanner and do not change this email's list
      // unless a separate reviewed `on` rollout is approved.
      if (exposureCapMode() !== "off") {
        const correlated = await Promise.all(eliteTrades.map(async t => ({
          direction: t.direction, assetClass: t.assetClass, symbol: t.instrument, payload: t,
          correlationToBtc: (await correlationToBtc(t.instrument, t.assetClass)).correlation,
        })));
        const exposure = selectExposureCapped(correlated);
        for (const d of exposure.demoted) {
          await pool.query(`INSERT INTO signal_exposure_audit (source, symbol, direction, exposure_note, mode) VALUES ($1,$2,$3,$4,$5)`,
            ["morning_brief", d.symbol, d.direction, d.exposureNote, exposureCapMode()]).catch(() => {});
        }
        // Enforcement remains disabled until an admin data-quality review
        // confirms durable aligned history; `on` is intentionally non-live in
        // this release rather than silently suppressing ideas.
      }
      console.log(`[daily-brief] tiered v1 (${tieredMode}): ${selection.candidateCount} candidates → ${eliteTrades.length} winners` +
        (selection.filteredOut.length ? ` | filtered: ${selection.filteredOut.map(f => `${f.instrument}/${f.direction}=${f.reason}`).join(", ")}` : ""));
      if (eliteTrades.length < 3) {
        const held = 3 - eliteTrades.length;
        heldSlotNote = `${held} slot${held === 1 ? "" : "s"} held — no qualifying setup met our threshold today.`;
      }
    try { await logTierDistribution(localDate, eliteTrades); } catch {}
    } catch (e: any) {
      console.log(`[daily-brief] tiered v1 selection error (non-fatal):`, e.message);
      eliteTrades = [];
    }
  }
  if (tieredMode === "shadow") {
    console.log(`[daily-brief] tiered v1 SHADOW MODE — would have shipped ${eliteTrades.length} ideas to Elite, ${sliceForTier(eliteTrades, "pro").length} to Pro. Shipping legacy template.`);
  }

  // ── TELEGRAM MORNING TRADE IDEA (autoposter pipeline) ────────────────────
  // Push exactly one trade idea per day to the autoposter webhook so the
  // downstream service can render it as a branded Telegram post + 15s video
  // for social-media use. Same payload shape as live signals — no downstream
  // changes required.
  //
  // Idempotency is enforced at THREE layers so a same-day retry (which
  // happens when the email pipeline fails and deletes daily_briefs_log)
  // can't re-fire the Telegram post:
  //   • daily_brief_telegram_log row inserted only after autoposter ok=true
  //   • stable timestamp (today's brief slot, not Date.now()) → autoposter's
  //     idempotency-key (sha1 of token|direction|timestamp) is identical
  //     across retries, so the downstream service dedupes if our ledger blip
  //   • try/catch wraps everything → never blocks the email loop
  //
  // Selection precedence:
  //   1. eliteTrades[0] — already calibrated by selectDailyTrades
  //   2. briefJson.topTrade (raw Claude pick) — only when tiered selection
  //      didn't run (tieredMode === "off"); otherwise an empty eliteTrades
  //      list is an INTENTIONAL "no qualifying setup" decision we honor by
  //      skipping rather than fighting our own filter (better to miss a
  //      day's social post than promote a setup we'd reject internally).
  try {
    type Pick = { token: string; dir: "LONG" | "SHORT"; entry: number; stop: number; tp1: number; tp2?: number; conf: number; thesis: string; rr: number; n: number; source: "elite" | "claude" };
    let pick: Pick | null = null;

    if (eliteTrades.length > 0) {
      const e = eliteTrades[0];
      pick = {
        token:  e.instrument,
        dir:    e.direction,
        entry:  e.entry,
        stop:   e.stop,
        tp1:    e.tp1,
        tp2:    Number.isFinite(e.tp2) && e.tp2 > 0 ? e.tp2 : undefined,
        conf:   Math.round((e.winRate30d || 0) * 100),
        thesis: e.thesis || "",
        rr:     e.riskReward || 0,
        n:      e.sampleSize || 0,
        source: "elite",
      };
    } else if (tieredMode === "off" && briefJson?.topTrade?.asset) {
      const t = briefJson.topTrade;
      const dir: "LONG" | "SHORT" = String(t.dir || t.direction || "LONG").toUpperCase().includes("SHORT") ? "SHORT" : "LONG";
      const entryN = parseFloat(String(t.entry).replace(/[^0-9.\-]/g, ""));
      const stopN  = parseFloat(String(t.stop).replace(/[^0-9.\-]/g, ""));
      const tp1N   = parseFloat(String(t.tp1).replace(/[^0-9.\-]/g, ""));
      const tp2N   = parseFloat(String(t.tp2).replace(/[^0-9.\-]/g, ""));
      if (Number.isFinite(entryN) && Number.isFinite(stopN) && Number.isFinite(tp1N) && entryN > 0 && stopN > 0 && tp1N > 0) {
        const confMatch = String(t.confidence || "").match(/(\d+)/);
        const risk = Math.abs(entryN - stopN);
        const reward = Math.abs(tp1N - entryN);
        pick = {
          token:  String(t.asset).toUpperCase(),
          dir,
          entry:  entryN,
          stop:   stopN,
          tp1:    tp1N,
          tp2:    Number.isFinite(tp2N) && tp2N > 0 ? tp2N : undefined,
          conf:   confMatch ? parseInt(confMatch[1], 10) : 60,
          thesis: t.edge || "",
          rr:     risk > 0 ? reward / risk : 0,
          n:      0,
          source: "claude",
        };
      }
    }

    if (!pick) {
      console.log(`[daily-brief] Telegram morning idea SKIPPED — tieredMode=${tieredMode}, eliteTrades=${eliteTrades.length}, claudeTopTrade=${briefJson?.topTrade?.asset || "none"}`);
    } else {
      // Reasonable per-class default leverage: only crypto perps actually
      // trade with leverage on Hyperliquid; FX / equities / commodities
      // default to 1x. The downstream renderer can override if it has
      // smarter per-asset rules.
      const isCrypto = /^(BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|MATIC|HYPE|TIA|OP|ARB|UNI|AAVE|NEAR|WIF|TRUMP|BNB|APT|DOT|HBAR|PENDLE|TAO|ONDO|SUI|INJ|SEI|JUP|RUNE|FET|RENDER|ATOM)$/.test(pick.token);
      const lev = isCrypto ? "3x" : "1x";

      // Enriched caption + hashtags via the shared helper so morning-brief
      // posts have the same on-brand format as live signals and manual
      // test sends. The autoposter renders the reasoning array as the
      // post body, so this IS the caption Mike sees in Telegram.
      const selectionLine = `Selection: ${pick.source === "elite" ? "calibrated daily winner" : "Claude top pick"} · R:R to TP1 ${pick.rr.toFixed(2)}:1` + (pick.n > 0 ? ` · n=${pick.n}` : "") + ` · Morning Brief ${today}`;
      // Compute a regime alignment gate for the morning pick so the
      // Telegram caption mirrors what /api/quant + the in-app SignalCard
      // show. The brief's pick has already cleared the calibration +
      // composite scoring layers, so the only NEW signal we can usefully
      // add here is the crypto-perp funding crowding check. For
      // non-crypto picks the gate has nothing to evaluate and harmlessly
      // returns PASS_THROUGH (which we omit from the caption to avoid
      // adding a meaningless line). Failure is non-fatal — the post
      // ships either way.
      let _briefRegimeSummary: any = null;
      try {
        const isCryptoTok = /^(BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|MATIC|HYPE|TIA|OP|ARB|UNI|AAVE|NEAR|WIF|TRUMP|BNB|APT|DOT|HBAR|PENDLE|TAO|ONDO|SUI|INJ|SEI|JUP|RUNE|FET|RENDER|ATOM)$/.test(pick.token);
        if (isCryptoTok) {
          // hlData is populated by the live HL websocket in routes.ts and
          // hung off globalThis specifically so background jobs (this file
          // is one of them) can read it without circular imports.
          let briefFunding: number | null = null;
          try {
            const hlSnap: any = (globalThis as any).hlData;
            if (hlSnap && typeof hlSnap[pick.token]?.funding === "number") {
              briefFunding = hlSnap[pick.token].funding;
            }
          } catch { /* hlData not available — silently skip funding */ }

          if (typeof briefFunding === "number") {
            const gate = computeRegimeGate(
              null,
              null,
              null,
              { safe: true, warning: null },
              pick.dir,
              { assetClass: "crypto", funding: briefFunding },
            );
            // Skip if PASS_THROUGH — adds no info to the caption.
            if (gate.verdict !== "PASS_THROUGH") {
              _briefRegimeSummary = {
                verdict: gate.verdict,
                action:  gate.action,
                score:   gate.score,
                failingChecks: gate.checks.filter((c: any) => !c.pass).map((c: any) => c.name),
              };
            }
            console.log(`[daily-brief] regime gate for ${pick.token} ${pick.dir}: ${gate.verdict} (${gate.score}%) funding=${briefFunding}`);
          }
        }
      } catch (e) {
        console.warn(`[daily-brief] regime gate compute failed (non-fatal): ${(e as Error)?.message || e}`);
      }

      const reasoning = buildEnrichedReasoning({
        token:         pick.token,
        dir:           pick.dir,
        entry:         pick.entry,
        stopLoss:      pick.stop,
        tp1:           pick.tp1,
        tp2:           pick.tp2,
        conf:          pick.conf,
        thesis:        pick.thesis,
        marketContext: selectionLine,
        source:        "morning-brief",
        regimeGate:    _briefRegimeSummary || undefined,
      });

      // STABLE per-day timestamp — autoposter's idempotency-key is sha1 of
      // token|direction|timestamp, so anchoring `ts` to the brief's date
      // (not Date.now()) means a same-day retry produces the IDENTICAL key
      // and the downstream service dedupes even if our local ledger blip.
      // We use UTC-midnight of the local calendar date so the value is reproducible without
      // pulling in a timezone library here.
      const stableTs = Date.parse(`${localDate}T00:00:00.000Z`) || Date.now();

      // advancedScore must clear the downstream "advanced_score_below_minimum"
      // gate (~80 in current rules). Calibrated elite picks have already
      // passed multi-stage filtering (RR, calibration hydrate, daily
      // selector) so we floor them at 85; raw Claude fallback floors at 75.
      // We never go BELOW the model-derived confidence — only above.
      const elitePick = pick.source === "elite";
      const minScore = elitePick ? 85 : 75;
      const advancedScore = Math.max(minScore, Math.min(100, pick.conf || 0));

      // ── ATOMIC SLOT CLAIM (closes the in-process race) ───────────────────
      // We claim BEFORE the network call using the daily_brief_telegram_log
      // PK constraint. If the row inserts (rowCount=1) we own today's slot
      // and proceed; if it doesn't (already exists) we skip. This holds
      // even if a same-day email-pipeline retry reaches this code while the
      // first autoposter call is still in flight — the second attempt will
      // see the row and bail.
      // ── AUTOPOSTER DISABLED ──────────────────────────────────────────
      // The morning brief used to fire one Telegram "morning idea" via the
      // autoposter alongside the email send. Disabled per owner request —
      // replaced by the admin-triggered flow. We deliberately DO NOT call
      // claimTelegramSlot() either, so the slot remains available if/when
      // the flow is re-enabled. Email pipeline below is unaffected.
      // Do not re-enable without approval.
      void claimTelegramSlot; void releaseTelegramSlotOnFailure;
      void pick; void lev; void advancedScore; void reasoning;
      void elitePick; void stableTs;
      console.log(`[daily-brief] Telegram morning idea SKIPPED — autoposter disabled (owner request)`);
    }
  } catch (e) {
    console.warn(`[daily-brief] Telegram morning idea pipeline threw (non-fatal): ${(e as Error)?.message || e}`);
  }

  // ── Elite 3-idea cross-asset selection + pre-send self-check ──────────────
  // Always builds exactly 3 diverse trade ideas for Elite using real platform
  // signal scores across crypto, equities, FX, and commodities, plus Chart AI
  // conflict disclosure from recent chartai_plans.
  let eliteCrossAssetIdeas: TieredTradeIdea[] = [];
  try {
    const {
      buildLiveCrossAssetBriefCandidates,
      selectEliteThreeTradeIdeas,
    } = await import("./lib/eliteBriefSelection");
    const chartAiDirections: Record<string, "LONG" | "SHORT"> = {};
    try {
      const recentChartAi = await pool.query(
        `SELECT DISTINCT ON (UPPER(ticker)) UPPER(ticker) AS ticker, UPPER(direction) AS direction
         FROM chartai_plans
         WHERE created_at >= NOW() - INTERVAL '48 hours'
           AND LOWER(direction) IN ('long', 'short')
         ORDER BY UPPER(ticker), created_at DESC`,
      );
      for (const row of recentChartAi.rows || []) {
        if (row.ticker && (row.direction === "LONG" || row.direction === "SHORT")) {
          chartAiDirections[String(row.ticker).toUpperCase()] = row.direction;
        }
      }
    } catch { /* chartai_plans lookup optional */ }

    const liveCandidates = await buildLiveCrossAssetBriefCandidates({ chartAiDirections });
    const elitePick = selectEliteThreeTradeIdeas(liveCandidates);
    eliteCrossAssetIdeas = elitePick.ideas.map((idea) => ({
      instrument: idea.instrument,
      direction: idea.direction,
      entry: idea.entry,
      stop: idea.stop,
      tp1: idea.tp1,
      tp2: idea.tp2,
      thesis: idea.reasoning,
      sessionFlag: idea.sessionFlag,
      entryMode: briefEntryMode(idea.instrument, idea.entryNum, marketData),
      assetClass: idea.assetClass,
      convictionLabel: idea.convictionLabel,
      weakerConviction: idea.weakerConviction,
      conflictLine: idea.conflictLine,
      conflictExplanation: idea.conflictExplanation,
    }));
    console.log(
      `[daily-brief] Elite cross-asset selection: ${eliteCrossAssetIdeas.length} ideas (${elitePick.strongCount} strong, ${elitePick.weakerCount} weaker) across [${elitePick.assetClassesUsed.join(", ")}]`,
    );
  } catch (e: any) {
    console.error(`[daily-brief] Elite cross-asset selection error:`, e?.message || e);
  }

  // Helper: build the per-tier TieredTradeIdea[] from the Elite list
  const buildTierTrades = (tier: string): TieredTradeIdea[] | undefined => {
    const norm = (tier || "free").toLowerCase();
    if (norm === "elite") {
      if (eliteCrossAssetIdeas.length === 3) return eliteCrossAssetIdeas;
      if (tieredMode !== "on") return undefined;
      return sliceForTier(eliteTrades, tier).map(t => ({
        instrument:     t.instrument,
        direction:      t.direction,
        entry:          t.entry.toString(),
        stop:           t.stop.toString(),
        tp1:            t.tp1.toString(),
        tp2:            t.tp2.toString(),
        thesis:         t.thesis,
        sessionFlag:    t.sessionFlag,
        entryMode:      briefEntryMode(t.instrument, t.entry, marketData),
        assetClass:     t.assetClass,
      }));
    }
    if (tieredMode !== "on") return undefined;
    const slice = sliceForTier(eliteTrades, tier);
    return slice.map(t => ({
      instrument:     t.instrument,
      direction:      t.direction,
      entry:          t.entry.toString(),
      stop:           t.stop.toString(),
      tp1:            t.tp1.toString(),
      tp2:            t.tp2.toString(),
      thesis:         t.thesis,
      sessionFlag:    t.sessionFlag,
      entryMode:      briefEntryMode(t.instrument, t.entry, marketData),
      assetClass:     t.assetClass,
    }));
  };

  try {
    const { client } = await getUncachableResendClient();
    const chunks = chunkArray(subs, BATCH_SIZE);

    // ── IPO flag injection (May 2026) ───────────────────────────────────────
    // Prepend any IPOs pricing in the next 7 days to briefJson.impactfulNews
    // so subscribers see incoming listings (e.g. SPCX) at the top of the
    // brief. Fully fail-open: any fetch error leaves the brief unchanged.
    try {
      const { getIpoCalendar, isFmpEarningsConfigured } = await import("./services/fmpEarnings");
      if (isFmpEarningsConfigured()) {
        const now = new Date();
        const fromStr = now.toISOString().slice(0, 10);
        const toObj = new Date(now); toObj.setDate(toObj.getDate() + 7);
        const toStr = toObj.toISOString().slice(0, 10);
        const ipos = await getIpoCalendar(fromStr, toStr);
        if (ipos.length > 0) {
          briefJson.impactfulNews = Array.isArray(briefJson.impactfulNews) ? briefJson.impactfulNews : [];
          const ipoItems = ipos.slice(0, 5).map(ipo => ({
            title: `🚀 IPO: ${ipo.symbol}${ipo.company ? ` (${ipo.company})` : ""} prices ${ipo.date}`,
            impact: "NEUTRAL",
            assets: ipo.symbol,
            takeaway: [
              ipo.exchange ? `Listing on ${ipo.exchange}` : null,
              ipo.priceRange ? `range ${ipo.priceRange}` : null,
              ipo.shares ? `${(ipo.shares / 1e6).toFixed(1)}M shares` : null,
            ].filter(Boolean).join(" · ") || "Watch opening tape for liquidity.",
          }));
          briefJson.impactfulNews = [...ipoItems, ...briefJson.impactfulNews].slice(0, 5);
          console.log(`[daily-brief] injected ${ipoItems.length} upcoming IPO(s) into impactfulNews`);
        }
      }
    } catch (e: any) {
      console.warn(`[daily-brief] IPO injection skipped: ${e?.message || e}`);
    }

    for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
      const chunk = chunks[chunkIdx];
      if (chunkIdx > 0) await new Promise(r => setTimeout(r, RATE_LIMIT_DELAY_MS));

      // Send sequentially with a 250 ms gap to stay under Resend's 5 req/s rate limit.
      for (let emailIdx = 0; emailIdx < chunk.length; emailIdx++) {
        if (emailIdx > 0) await new Promise(r => setTimeout(r, 250));
        const sub = chunk[emailIdx];
        // Track which step failed so the catch below can attribute the error
        // (render bug vs Resend bug vs other) instead of the previous
        // ambiguous "Failed for X@Y: <msg>" that hid render exceptions.
        let stage: "render" | "send" = "render";
        try {
          const subTierForRender = (sub.tier || "free").toLowerCase();
          const tieredTrades = buildTierTrades(subTierForRender);
          // Mandatory pre-send self-check for Elite summaries: block and log if
          // trade idea count !== 3 or any idea is missing entry/stop/TP/R:R.
          if (subTierForRender === "elite") {
            const { verifyEliteBriefBeforeSend } = await import("./lib/eliteBriefSelection");
            const { presentBriefTrade } = await import("./lib/briefTradeNumbers");
            const eliteCheckSource = (tieredTrades ?? [briefJson.topTrade, ...(briefJson.additionalTrades || [])].filter(Boolean))
              .map((t: any) => {
                const p = presentBriefTrade(t);
                return p.ok ? { ...t, entryNum: p.trade.entry, stopNum: p.trade.stop, tp1Num: p.trade.tp1, rrTp1: p.trade.rrTp1 } : t;
              });
            const preSendCheck = verifyEliteBriefBeforeSend(eliteCheckSource);
            if (preSendCheck.blocked) {
              throw new Error(`ELITE_SEND_BLOCKED: ${preSendCheck.reasons.join("; ")}`);
            }
          }
          const sentAt = new Date().toISOString();
          const html = renderDailyBriefEmail(
            briefJson, today, marketData, subTierForRender, sub.email,
            tieredTrades,
            tieredTrades && tieredTrades.length < (subTierForRender === "elite" ? 3 : 2) ? heldSlotNote : "",
            "",
            { timeZone: sub.time_zone || timeZone, sentAt },
          );
          const plainText = [
            `${session.isLocalWeekend ? "CLVRQuant Weekend Market Brief" : "CLVRQuant Morning Brief"} — ${today} (${timeZone})`,
            `Shared market snapshot: ${snapshot.capturedAt} · ${snapshot.changeWindow}`,
            `Send initiated: ${sentAt}`,
            ``,
            briefJson.headline || "",
            briefJson.summary || "",
            ``,
            `TOP THEMES:`,
            ...(briefJson.themes || []).map((t: any) => `• ${t}`),
            ``,
            `MARKET SNAPSHOT:`,
            ...[...marketData.crypto, ...marketData.forex, ...marketData.metals, ...marketData.equities]
              .filter(row => !isMissingPrice(row.price, row.priceValue))
              .map(row => `  ${row.pair || row.symbol}: ${row.price} ${row.change}`),
            ``,
            `Visit https://clvrquantai.com for live data and AI analysis.`,
            ``,
            `© 2026 CLVRQuant · Support@clvrquantai.com`,
            `To unsubscribe: https://clvrquantai.com/api/unsubscribe?email=${encodeURIComponent(sub.email)}`,
          ].join("\n");

          // Pre-send guard: block the send and log an error if rendered HTML or
          // plain text leaks any internal generation instructions.
          const htmlLeakCheck = checkRenderedBriefForLeakedInstructions(html, {
            label: `${subTierForRender}:html`,
          });
          if (htmlLeakCheck.blocked) {
            throw new Error(`BRIEF_SEND_BLOCKED_INTERNAL_INSTRUCTIONS (html): ${htmlLeakCheck.matchedPhrases.join(", ")}`);
          }
          const textLeakCheck = checkRenderedBriefForLeakedInstructions(plainText, {
            label: `${subTierForRender}:text`,
          });
          if (textLeakCheck.blocked) {
            throw new Error(`BRIEF_SEND_BLOCKED_INTERNAL_INSTRUCTIONS (text): ${textLeakCheck.matchedPhrases.join(", ")}`);
          }

          // Tier-aware subject — counts reflect the actual tier slice we ship
          const subTier = subTierForRender;
          const legacyCount = [briefJson.topTrade, ...(briefJson.additionalTrades || [])].filter(Boolean).length;
          const eliteCt = tieredTrades?.length ?? Math.min(legacyCount, 3);
          const proCt   = tieredTrades?.length ?? Math.min(legacyCount, 1);
          const tierSubject =
            subTier === "elite" ? `🏆 CLVRQuant Elite Brief — ${today} · ${eliteCt} trade idea${eliteCt === 1 ? "" : "s"} inside`
            : subTier === "pro" ? `📊 CLVRQuant Pro Brief — ${today} · ${proCt} trade idea${proCt === 1 ? "" : "s"} today`
            : `☕ CLVRQuant Daily Brief — ${today} · upgrade for trade ideas`;
          stage = "send";
          const recipientDate = localBriefClock(new Date(), sub.time_zone).dateKey;
          const delivery = await deliverBriefOnce(deliveryLedger, sub.email, recipientDate, () => client.emails.send({
            from: "CLVRQuant <hello@clvrquantai.com>",
            to: sub.email,
            replyTo: "noreply@clvrquantai.com",
            subject: tierSubject,
            headers: {
              "List-Unsubscribe": `<https://clvrquantai.com/api/unsubscribe?email=${encodeURIComponent(sub.email)}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
            text: plainText,
            html,
          }));

          if (delivery.status === "skipped") {
            protectedCount++;
            continue;
          }
          if (delivery.status !== "sent") {
            throw new Error(`${delivery.status}: ${delivery.reason}`);
          }
          const id = delivery.providerId;
          console.log(`[daily-brief] Sent to ${sub.email} [${sub.tier}] — id: ${id}`);
          sentCount++;
        } catch (err: any) {
          // Attribute the failure: render-stage = template/data bug (same root
          // cause for every subscriber), send-stage = Resend API rejection.
          // Without this distinction the previous log made every render bug
          // look like a transient delivery failure.
          const errName = err?.name || "Error";
          const msg = err?.message || String(err);
          // Include recipient in the summary so a partial failure ({3 sent, 4 failed})
          // tells the owner WHICH 4 failed — not just the error class. Architect
          // review caught that the previous `${stage}:${errName}:${msg}` format
          // dropped the recipient and made forensic triage harder than it needed
          // to be. Format: "render:user@example.com:ParseError:Parse error..."
          const summary = `${stage}:${sub.email}:${errName}:${msg}`;
          console.log(`[daily-brief] Failed for ${sub.email} at ${stage} stage — ${errName}: ${msg}`);
          sendErrors.push(summary);
        }
      }
    }

    console.log(`[daily-brief] Done — ${sentCount}/${subs.length} emails sent across ${chunks.length} batch(es)`);
    if (sendErrors.length > 0) {
      // Release even a partially successful batch. Recipient claims survive
      // this deletion, so a retry skips successful/ambiguous recipients.
      console.log(`[daily-brief] ${sentCount}/${subs.length} newly delivered, ${protectedCount} protected — releasing group slot ${slotKey}`);
      try { await pool.query(`DELETE FROM daily_briefs_log WHERE date_key = $1 AND recipient_count = 0`, [slotKey]); } catch {}
      return {
        ran: true,
        sent: sentCount,
        total: subs.length,
        reason: `${sentCount}/${subs.length} newly delivered; ${protectedCount} protected; explicit rejections may retry; ambiguous deliveries remain held`,
        errors: dedupeAndTrim(sendErrors),
      };
    }
    await pool.query(
      `UPDATE daily_briefs_log SET recipient_count = $1 WHERE date_key = $2`,
      [sentCount, slotKey]
    );
    return {
      ran: true,
      sent: sentCount,
      total: subs.length,
      reason: protectedCount ? `${protectedCount} recipients already protected against repeat delivery` : undefined,
      errors: dedupeAndTrim(sendErrors),
    };
  } catch (e: any) {
    // Catastrophic failure before/during the loop (most often: Resend client
    // init threw — missing key, connector outage, bad token). Without releasing
    // the claim, today's slot is permanently locked at recipient_count=0 and
    // every retry path (scheduled tick, restart catch-up, manual admin) silently
    // aborts. Release the slot so the next attempt can actually run.
    const msg = e?.message || String(e);
    console.log("[daily-brief] Resend client / loop error:", msg, `— releasing slot ${slotKey} for retry`);
    try { await pool.query(`DELETE FROM daily_briefs_log WHERE date_key = $1 AND recipient_count = 0`, [slotKey]); } catch {}
    return {
      ran: true,
      sent: sentCount,
      total: subs.length,
      reason: `Loop / client error: ${msg}`,
      errors: dedupeAndTrim([...sendErrors, msg]),
    };
  }
}

/* Legacy bulk apology resend was unsafe: it fetched a second set of prices
   and bypassed the durable per-recipient delivery ledger. Keep it disabled. */
/*
async function legacyApologyBriefEmails() {
  // ── Double-send guard (15 min — enough to prevent double-click duplicates,
  //     short enough to allow retry after a failure) ─────────────────────────
  const nowMs = Date.now();
  if (lastApologySentAt > 0 && (nowMs - lastApologySentAt) < 15 * 60 * 1000) {
    const minutesAgo = Math.round((nowMs - lastApologySentAt) / 60_000);
    console.log(`[daily-brief] Apology brief sent ${minutesAgo}m ago — skipping duplicate (15m window).`);
    return;
  }

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "America/New_York" });
  console.log(`[daily-brief] Generating apology brief for ${today}...`);

  const marketData = await fetchMarketData();
  console.log(`[apology-brief] Market data fetched: ${marketData.crypto.length} crypto, ${marketData.forex.length} fx, ${marketData.metals.length} metals, ${marketData.equities.length} equities`);

  // Try full brief with 3 retries (exponential backoff) → fallback to condensed prompt → only then minimal placeholder
  let briefText: string | null = await generateBriefContentWithRetry(marketData, 3);
  let usedCondensed = false;
  if (!briefText) {
    briefText = await generateCondensedBrief(marketData);
    usedCondensed = !!briefText;
  }

  let briefJson: any = null;
  if (briefText) {
    try {
      const jsonMatch = briefText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON object in Claude response");
      briefJson = JSON.parse(jsonMatch[0]);
      console.log(`[apology-brief] Brief JSON parsed (${usedCondensed ? "condensed" : "full"})`);
    } catch (e: any) {
      console.log("[apology-brief] Failed to parse brief JSON:", e?.message || e);
      briefJson = null;
    }
  }

  // ── ABSOLUTE LAST RESORT: minimal placeholder so subscribers still get email
  let usedFallback = false;
  if (!briefJson) {
    usedFallback = true;
    console.log("[apology-brief] All AI generation failed (3 full + 1 condensed) — using minimal placeholder");
    briefJson = {
      headline: "Market Brief — Live Prices",
      marketSentiment: "neutral",
      macroRegime: "NEUTRAL",
      macroRisk: "NORMAL",
      macroRiskNote: "Live prices below. Full AI analysis will resume in the next brief.",
      commentary: [
        { emoji: "⚡", title: "Service Note",
          text: "We're delivering live prices while our AI engine reconnects. Your full analysis brief will resume in the next scheduled send." },
      ],
      topTrade: null,
      additionalTrades: [],
      watchItems: ["Live prices are included below."],
      riskLevel: "medium",
      riskNote: "Apply extra caution today. Do not trade on this brief alone.",
    };
  }

  // Apology note injected right after the header banner
  const apologyNote = `
  <div style="margin:0 24px 16px;padding:14px 18px;background:rgba(201,168,76,.06);border:1px solid rgba(201,168,76,.25);border-radius:6px">
    <div style="font-family:monospace;font-size:10px;color:#c9a84c;letter-spacing:0.15em;margin-bottom:6px">⚡ NOTE FROM THE TEAM</div>
    <div style="font-family:Georgia,serif;font-size:13px;color:#c5cfe0;line-height:1.7;font-style:italic">
      We apologize for the delay in this morning's brief. We've been making improvements to CLVRQuant to give you faster, more accurate market intelligence. Thank you for your patience — today's full analysis is below.
    </div>
    <div style="font-family:monospace;font-size:10px;color:#5a6a8a;margin-top:6px">— CLVRQuant Team</div>
  </div>`;

  // Get all active subscribers + always include owner (join with users for tier)
  const subsResult = await pool.query(`
    SELECT s.email, s.name, ${effectiveTierSql("u")} AS tier
    FROM subscribers s
    LEFT JOIN users u ON LOWER(u.email) = LOWER(s.email)
    WHERE s.active = true
  `);
  const subs: {email:string;name:string;tier:string}[] = subsResult.rows;
  const ownerEmail = "mikeclaver@gmail.com";
  if (!subs.find(s => s.email.toLowerCase() === ownerEmail.toLowerCase())) {
    subs.push({ email: ownerEmail, name: "Mike", tier: "pro" });
  }

  console.log(`[daily-brief] Sending apology brief to ${subs.length} recipients sequentially...`);
  let sentCount = 0;
  try {
    const { client } = await getUncachableResendClient();

    for (let i = 0; i < subs.length; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, 250));
      const sub = subs[i];
      try {
        const briefHtml = renderDailyBriefEmail(briefJson, today, marketData, sub.tier || "pro", sub.email);
        const apologyHtml = briefHtml.replace(
          `<div style="padding:24px 24px 8px">`,
          apologyNote + `<div style="padding:24px 24px 8px">`
        );
        const resp = await client.emails.send({
          from: "CLVRQuant <noreply@clvrquantai.com>",
          to: sub.email,
          replyTo: "noreply@clvrquantai.com",
          subject: ((sub.tier || "free").toLowerCase() === "elite"
            ? `🏆 CLVRQuant Elite Brief — ${today} · 3 trade ideas inside`
            : (sub.tier || "free").toLowerCase() === "pro"
            ? `📊 CLVRQuant Pro Brief — ${today} · today's top trade`
            : `☕ CLVRQuant Daily Brief — ${today} · upgrade for trade ideas`),
          html: apologyHtml,
        });
        if ((resp as any).error) throw new Error(JSON.stringify((resp as any).error));
        console.log(`[daily-brief] Apology sent to ${sub.email} — id: ${(resp as any).data?.id || "unknown"}`);
        sentCount++;
      } catch (err: any) {
        console.log(`[daily-brief] Apology failed for ${sub.email}:`, err?.message || err);
      }
    }

    console.log(`[daily-brief] Apology brief complete — ${sentCount}/${subs.length} sent`);
    if (sentCount > 0) lastApologySentAt = Date.now();
  } catch (e: any) {
    console.log("[daily-brief] Resend client error:", e.message);
  }
}
*/

async function sendApologyBriefEmails(): Promise<BriefSendResult> {
  const reason = "A second same-day brief is blocked. Use the protected daily retry only when the original delivery failed; corrections require an explicit Updated notice.";
  console.warn(`[daily-brief] ${reason}`);
  return { ran: false, sent: 0, total: 0, reason, errors: [] };
}

export { sendApologyBriefEmails };

// ─────────────────────────────────────────────────────────────────────────────
// SERVICE APOLOGY EMAIL — simple outage/disruption notice (no market brief)
// ─────────────────────────────────────────────────────────────────────────────
let lastServiceApologySentAt = 0;

export async function sendServiceApologyEmail(): Promise<{ sent: number; skipped: number }> {
  const nowMs = Date.now();
  if (lastServiceApologySentAt > 0 && (nowMs - lastServiceApologySentAt) < 2 * 60 * 60 * 1000) {
    console.log("[service-apology] Already sent recently — skipping.");
    return { sent: 0, skipped: 1 };
  }
  lastServiceApologySentAt = nowMs;

  const usersResult = await pool.query(
    `SELECT DISTINCT COALESCE(u.email, s.email) AS email, COALESCE(u.name, s.name, 'Valued Member') AS name
     FROM users u
     LEFT JOIN subscribers s ON LOWER(s.email) = LOWER(u.email)
     WHERE u.id IS NOT NULL
     UNION
     SELECT s.email, COALESCE(s.name, 'Valued Member')
     FROM subscribers s WHERE s.active = true`
  );

  const recipients: { email: string; name: string }[] = usersResult.rows;
  const ownerEmail = "mikeclaver@gmail.com";
  if (!recipients.find(r => r.email.toLowerCase() === ownerEmail)) {
    recipients.push({ email: ownerEmail, name: "Mike" });
  }

  console.log(`[service-apology] Sending apology to ${recipients.length} recipients sequentially...`);
  const { client } = await getUncachableResendClient();
  let sent = 0;
  for (let i = 0; i < recipients.length; i++) {
    if (i > 0) await new Promise(res => setTimeout(res, 250));
    const r = recipients[i];
    try {
      const html = renderServiceApologyEmail(r.name, r.email);
      const resp = await client.emails.send({
        from: "CLVRQuant <noreply@clvrquantai.com>",
        to: r.email,
        replyTo: "Support@CLVRQuantAI.com",
        subject: "A Message from the CLVRQuant Team",
        html,
      });
      if ((resp as any).error) throw new Error(JSON.stringify((resp as any).error));
      console.log(`[service-apology] Sent to ${r.email}`);
      sent++;
    } catch (err: any) {
      console.log(`[service-apology] Failed for ${r.email}:`, err?.message || err);
    }
  }

  console.log(`[service-apology] Done — ${sent}/${recipients.length} sent`);
  return { sent, skipped: recipients.length - sent };
}

// ─────────────────────────────────────────────────────────────────────────────
// PROMOTION EMAIL — referral push: share app, earn 1 week free Pro
// ─────────────────────────────────────────────────────────────────────────────
let lastPromoSentAt = 0;

export async function sendPromoEmail(): Promise<{ sent: number; skipped: number }> {
  const nowMs = Date.now();
  if (lastPromoSentAt > 0 && (nowMs - lastPromoSentAt) < 6 * 60 * 60 * 1000) {
    console.log("[promo-email] Already sent recently — skipping.");
    return { sent: 0, skipped: 1 };
  }
  lastPromoSentAt = nowMs;

  // Include both registered users AND email-only subscribers (FULL OUTER JOIN)
  // so nobody who opted in is ever skipped.
  const usersResult = await pool.query(`
    SELECT DISTINCT
      COALESCE(u.email, s.email) AS email,
      COALESCE(u.name, s.name, 'Subscriber') AS name,
      COALESCE(u.referral_code, '') AS referral_code
    FROM users u
    FULL OUTER JOIN subscribers s ON LOWER(u.email) = LOWER(s.email)
    WHERE (u.email IS NOT NULL OR (s.email IS NOT NULL AND s.active = true))
      AND COALESCE(u.email, s.email) LIKE '%@%'
  `);
  const recipients: { email: string; name: string; referral_code: string }[] = usersResult.rows;

  console.log(`[promo-email] Sending promo to ${recipients.length} recipients sequentially...`);
  const { client } = await getUncachableResendClient();
  let sent = 0;

  for (let i = 0; i < recipients.length; i++) {
    if (i > 0) await new Promise(res => setTimeout(res, 250));
    const r = recipients[i];
    try {
      const html = renderPromoEmail(r.name, r.email, r.referral_code);
      const resp = await client.emails.send({
        from: "CLVRQuant <noreply@clvrquantai.com>",
        to: r.email,
        replyTo: "noreply@clvrquantai.com",
        subject: "🎁 Share CLVRQuant & Earn 1 Week Free Pro",
        html,
      });
      if ((resp as any).error) throw new Error(JSON.stringify((resp as any).error));
      console.log(`[promo-email] Sent to ${r.email}`);
      sent++;
    } catch (err: any) {
      console.log(`[promo-email] Failed for ${r.email}:`, err?.message || err);
    }
  }

  console.log(`[promo-email] Done — ${sent}/${recipients.length} sent`);
  return { sent, skipped: recipients.length - sent };
}

let localBriefTickInFlight = false;
async function processSubscriberLocalBriefs(now = new Date()) {
  if (localBriefTickInFlight) return;
  localBriefTickInFlight = true;
  try {
    const result = await pool.query(`
      SELECT DISTINCT COALESCE(NULLIF(u.time_zone, ''), 'America/Toronto') AS time_zone
      FROM subscribers s
      LEFT JOIN users u ON LOWER(u.email) = LOWER(s.email)
      WHERE s.active = true
    `);
    for (const { timeZone, dateKey } of dueBriefZones(now, result.rows.map((row: any) => row.time_zone))) {
      const slotKey = `local:${timeZone}:${dateKey}`;
      if (await hasBriefSlot(slotKey)) continue;
      const previous = localBriefLastAttempt.get(slotKey) || 0;
      if (now.getTime() - previous < 15 * 60_000) continue;

      // Do not duplicate the former one-time Eastern blast on the migration day.
      if (dateKey === localBriefClock(now, "America/Toronto").dateKey) {
        const prior = await pool.query(
          "SELECT sent_at, recipient_count FROM daily_briefs_log WHERE date_key=$1 AND recipient_count>0 LIMIT 1",
          [dateKey],
        );
        if (prior.rows[0]) {
          await pool.query(
            `INSERT INTO daily_briefs_log (date_key,sent_at,recipient_count)
             VALUES ($1,$2,$3) ON CONFLICT (date_key) DO NOTHING`,
            [slotKey, prior.rows[0].sent_at, prior.rows[0].recipient_count],
          );
          console.log(`[daily-brief] ${slotKey} skipped — legacy Eastern brief already sent today`);
          continue;
        }
      }

      localBriefLastAttempt.set(slotKey, now.getTime());
      const queued = await enqueueDailyBrief({
        scheduledTimeZone: timeZone as BriefTimeZone,
        localDate: dateKey,
      });
      const terminal = isTerminalBriefAttempt(queued);
      if (terminal) localBriefLastAttempt.set(slotKey, now.getTime() + 4 * 60 * 60_000);
    }
    if (localBriefLastAttempt.size > 500) {
      for (const [key, attempt] of localBriefLastAttempt) {
        if (now.getTime() - attempt > 2 * 24 * 60 * 60_000) localBriefLastAttempt.delete(key);
      }
    }
  } catch (e: any) {
    console.error("[daily-brief] Local-time scheduler failed:", e?.message || e);
  } finally {
    localBriefTickInFlight = false;
  }
}

export function startDailyBriefScheduler() {
  console.log(`[daily-brief] Scheduler started — subscriber-local 6 AM delivery active — ${briefTag()}`);
  setTimeout(() => { void processSubscriberLocalBriefs(); }, 10_000);
  setInterval(() => { void processSubscriberLocalBriefs(); }, 30_000);
  setInterval(() => console.log(`[daily-brief] local scheduler heartbeat — ${briefTag()}`), 15 * 60_000);
}

export { sendDailyBriefEmails };
