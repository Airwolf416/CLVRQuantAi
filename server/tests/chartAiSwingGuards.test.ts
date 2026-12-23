import test from "node:test";
import assert from "node:assert/strict";
import {
  applyChartAiSwingMath,
  computeChartAiLevelMetrics,
  verifyChartAiSwingCallBeforeRender,
} from "../../shared/chartAiSwingGuards.js";
import {
  resolveTokenUnlockConsensus,
  reconcileNarrativeUnlockClaims,
  parseCoinGlassUnlockHtml,
  parseVestreamUnlockHtml,
} from "../lib/chartAiTokenUnlocks";
import { verifyHistoricalPriceClaims } from "../lib/chartAiHistoryVerifier";
import { buildEngineConflict, formatEngineSignalVerdict } from "../lib/chartAiEngineConflict";
import { finalizeChartAiAnalysis } from "../lib/chartAiPostProcess";

test("STRK swing math derives exact per-TP R:R, headline R:R (to TP1), signed distances, and wide-stop flag", () => {
  const raw = {
    detected_asset: "STRK",
    timeframe: "1D",
    direction: "short",
    confidence: 62,
    entry: { price: 0.05310, type: "market" },
    stop_loss: 0.07500,
    take_profits: [
      { level: 1, price: 0.03800 },
      { level: 2, price: 0.02800 },
      { level: 3, price: 0.01800 },
    ],
    risk_reward: 1.45, // intentionally wrong LLM figure
    warnings: [],
  };

  const out = applyChartAiSwingMath(raw);
  assert.equal(out.rr_tp1, 0.69);
  assert.equal(out.rr_tp2, 1.15);
  assert.equal(out.rr_tp3, 1.6);
  assert.equal(out.risk_reward, 0.69);
  assert.equal(out.headline_rr_label, "R:R 0.69 (to TP1)");
  assert.equal(out.model_reported_rr, 1.45);

  assert.equal(out.stop_distance_pct, 41.2);
  assert.equal(out.stop_distance_label, "stop +41.2% from entry");
  assert.equal(out.wide_stop, true);
  assert.equal(out.wide_stop_warning, "wide stop — small size required");
  assert.ok(out.warnings.includes("wide stop — small size required"));

  assert.equal(out.take_profits[0].rr, 0.69);
  assert.equal(out.take_profits[0].distance_pct, -28.4);
  assert.equal(out.take_profits[0].distance_label, "TP1 -28.4%");
  assert.equal(out.take_profits[1].rr, 1.15);
  assert.equal(out.take_profits[1].distance_pct, -47.3);
  assert.equal(out.take_profits[2].rr, 1.6);
  assert.equal(out.take_profits[2].distance_pct, -66.1);

  // Non-wide stop (<= 20%) is not flagged
  const tight = computeChartAiLevelMetrics({
    direction: "long",
    entry: { price: 100 },
    stop_loss: 90,
    take_profits: [{ level: 1, price: 120 }],
  });
  assert.equal(tight.stop_distance_pct, -10);
  assert.equal(tight.wide_stop, false);
  assert.equal(tight.wide_stop_warning, null);
});

test("Pre-render R:R self-check passes aligned calls and blocks mismatched calls (>0.05)", () => {
  const aligned = applyChartAiSwingMath({
    detected_asset: "STRK",
    direction: "short",
    entry: { price: 0.05310 },
    stop_loss: 0.07500,
    take_profits: [
      { level: 1, price: 0.03800 },
      { level: 2, price: 0.02800 },
      { level: 3, price: 0.01800 },
    ],
  });
  const okRes = verifyChartAiSwingCallBeforeRender(aligned);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.blocked, false);

  const logs: string[] = [];
  const broken = { ...aligned, risk_reward: 1.45 };
  const badRes = verifyChartAiSwingCallBeforeRender(broken, {
    logger: { error: (msg: string) => logs.push(msg) },
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.blocked, true);
  assert.equal(badRes.mismatches.length, 1);
  assert.equal(badRes.mismatches[0].field, "risk_reward");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /RR_SELF_CHECK_BLOCKED/);
});

test("Token unlock cross-check cites sources, uses lower figure & flags >10% disagreement", () => {
  const cgHtml = `<meta name="description" content="The next STRK unlock is on 2026-12-15: 127.60M STRK (1.25% of total supply), with 39.6% already unlocked." />`;
  const vsHtml = `<div>15 Dec 2026</div><div>127.00M STRK</div>`;
  const cg = parseCoinGlassUnlockHtml(cgHtml, "STRK", "https://www.coinglass.com/currencies/STRK/vesting");
  const vs = parseVestreamUnlockHtml(vsHtml, "STRK", "https://www.vestream.io/tokens/strk");
  assert.ok(cg);
  assert.ok(vs);
  assert.equal(cg!.amountTokens, 127_600_000);
  assert.equal(vs!.amountTokens, 127_000_000);

  const agreed = resolveTokenUnlockConsensus("STRK", [cg!, vs!]);
  assert.equal(agreed.verified, true);
  assert.equal(agreed.disagreement_flagged, false);
  assert.equal(agreed.amount_tokens, 127_000_000);
  assert.match(agreed.citation, /CoinGlass/);
  assert.match(agreed.citation, /Vestream/);

  // >10% disagreement: 163M vs 127M (22.1%) -> must use 127M and flag disagreement
  const disagreed = resolveTokenUnlockConsensus("STRK", [
    { ...cg!, source: "CoinGlass", amountTokens: 163_000_000, amountDisplay: "163.00M STRK" },
    { ...vs!, source: "Tokenomist", amountTokens: 127_000_000, amountDisplay: "127.00M STRK" },
  ]);
  assert.equal(disagreed.disagreement_flagged, true);
  assert.equal(disagreed.amount_tokens, 127_000_000);
  assert.match(disagreed.disagreement_note || "", /127\.00M STRK/);

  // Narrative reconciliation replaces erroneous 163M unlock claim with verified ~127M + source
  const reconciled = reconcileNarrativeUnlockClaims(
    {
      reasoning: "Bearish ahead of the 163M STRK unlock on Dec 15.",
      news_context: "Dec 15 unlock of 163M STRK approaching.",
      warnings: [],
    },
    agreed,
  );
  assert.match(reconciled.reasoning, /~127M STRK/);
  assert.match(reconciled.reasoning, /CoinGlass/);
  assert.ok(!reconciled.reasoning.includes("163M"));
});

test("Historical price claim verifier flags unverified Oct high and verifies real low & bounce", () => {
  const candles = [
    { t: Date.UTC(2026, 9, 11), o: 0.09, h: 0.12706, l: 0.08, c: 0.11 }, // Oct 2026 high 0.12706
    { t: Date.UTC(2026, 10, 21), o: 0.04, h: 0.045, l: 0.02786, c: 0.03 },
    { t: Date.UTC(2026, 11, 3), o: 0.028, h: 0.032, l: 0.02445, c: 0.026 }, // Dec 2026 low 0.02445
    { t: Date.UTC(2026, 11, 6), o: 0.063, h: 0.08167, l: 0.054, c: 0.058 }, // +234% bounce
  ];

  const text =
    "STRK spiked to ~$0.137 in Oct 2026, later collapsed to ~$0.024, and staged a 155%+ bounce to ~$0.064.";
  const res = verifyHistoricalPriceClaims(text, candles);

  const octCheck = res.checks.find((c) => c.kind === "month_high");
  const lowCheck = res.checks.find((c) => c.kind === "range_low");
  const bounceCheck = res.checks.find((c) => c.kind === "pct_move");

  assert.ok(octCheck);
  assert.equal(octCheck!.verified, false);
  assert.equal(octCheck!.status, "unverified");
  assert.match(res.text, /spiked to ~\$0\.137 in Oct 2026 \(unverified\)/);

  assert.ok(lowCheck);
  assert.equal(lowCheck!.verified, true);

  assert.ok(bounceCheck);
  assert.equal(bounceCheck!.verified, true);
});

test("Signals engine conflict discloses both directions and plain-language difference", () => {
  const engineVerdict = formatEngineSignalVerdict({
    coin: "STRK",
    markPrice: 0.049,
    fundingRate: -0.0001,
    openInterest: 300_000_000,
    signal: "LONG",
    conviction: "STRONG",
    historyLabel: null,
    candleCount: 91,
    rsi14: 58.3,
    return7d: 78.5,
    return30d: 30.9,
    longScore: 5,
    shortScore: 0,
  });

  assert.equal(engineVerdict.label, "Signals engine: LONG strong 5/0");

  const conflict = buildEngineConflict("short", engineVerdict);
  assert.ok(conflict);
  assert.equal(conflict!.conflict, true);
  assert.equal(conflict!.summary, "Signals engine: LONG strong 5/0 vs Chart AI: SHORT");
  assert.match(conflict!.explanation || "", /trend and momentum/i);
  assert.match(conflict!.explanation || "", /structure and upcoming catalysts/i);
});

test("Full STRK post-processing pipeline integrates math, unlocks, candle check, and engine conflict", async () => {
  const raw = {
    detected_asset: "STRK",
    timeframe: "1D",
    direction: "short",
    confidence: 62,
    entry: { price: 0.05310, type: "market" },
    stop_loss: 0.07500,
    take_profits: [
      { level: 1, price: 0.03800 },
      { level: 2, price: 0.02800 },
      { level: 3, price: 0.01800 },
    ],
    risk_reward: 1.45,
    reasoning:
      "STRK spiked to ~$0.137 in Oct 2026, collapsed to ~$0.024, then staged a 155%+ bounce to ~$0.064 ahead of the 163M STRK unlock on Dec 15.",
    news_context: "Upcoming Dec 15 unlock of 163M STRK.",
    warnings: [],
  };

  const result = await finalizeChartAiAnalysis(raw, {
    assetHint: "STRK",
    skipLiveFetch: true,
    dailyCandles: [
      { t: Date.UTC(2026, 9, 11), h: 0.12706, l: 0.08, c: 0.11 },
      { t: Date.UTC(2026, 11, 3), h: 0.032, l: 0.02445, c: 0.026 },
      { t: Date.UTC(2026, 11, 6), h: 0.08167, l: 0.054, c: 0.058 },
    ],
    tokenUnlock: resolveTokenUnlockConsensus("STRK", [
      {
        source: "CoinGlass",
        url: "https://www.coinglass.com/currencies/STRK/vesting",
        symbol: "STRK",
        date: "2026-12-15",
        amountTokens: 127_600_000,
        amountDisplay: "127.60M STRK",
      },
      {
        source: "Vestream",
        url: "https://www.vestream.io/tokens/strk",
        symbol: "STRK",
        date: "2026-12-15",
        amountTokens: 127_000_000,
        amountDisplay: "127.00M STRK",
      },
    ]),
    engineSignal: {
      coin: "STRK",
      direction: "LONG",
      conviction: "strong",
      longScore: 5,
      shortScore: 0,
      label: "Signals engine: LONG strong 5/0",
      source: "hyperliquid_daily_engine",
    },
  });

  assert.equal(result.blocked, false);
  assert.equal(result.analysis.headline_rr_label, "R:R 0.69 (to TP1)");
  assert.equal(result.analysis.rr_tp1, 0.69);
  assert.equal(result.analysis.rr_tp2, 1.15);
  assert.equal(result.analysis.rr_tp3, 1.6);
  assert.equal(result.analysis.wide_stop, true);
  assert.match(result.analysis.reasoning, /\(unverified\)/);
  assert.match(result.analysis.reasoning, /~127M STRK/);
  assert.equal(result.analysis.engine_conflict.summary, "Signals engine: LONG strong 5/0 vs Chart AI: SHORT");
});
