import test from "node:test";
import assert from "node:assert/strict";
import {
  selectEliteThreeTradeIdeas,
  verifyEliteBriefBeforeSend,
  type EliteSignalCandidate,
} from "../lib/eliteBriefSelection";
import { renderDailyBriefEmail } from "../services/emailTemplates";
import { CRYPTO_SYMS, HL_PERP_SYMS, HL_TO_APP, HL_SCALE_FACTORS } from "../config/assets";
import { isHyperliquidScorerSupported } from "../lib/assetUniverse";

function makeCand(overrides: Partial<EliteSignalCandidate>): EliteSignalCandidate {
  return {
    instrument: "BTC",
    assetClass: "crypto",
    direction: "LONG",
    entry: 100,
    stop: 90,
    tp1: 115,
    tp2: 125,
    conviction: "STRONG",
    signalScore: 85,
    scoreLabel: "LONG strong 5/0",
    reasoning: "Daily trend and momentum aligned.",
    ...overrides,
  };
}

test("Elite selector returns exactly 3 ideas, prefers diversity (max 2/class), and computes exact R:R (to TP1)", () => {
  const candidates: EliteSignalCandidate[] = [
    makeCand({ instrument: "BTC", assetClass: "crypto", signalScore: 95, entry: 100, stop: 90, tp1: 115, tp2: 130 }),
    makeCand({ instrument: "ETH", assetClass: "crypto", signalScore: 92, entry: 200, stop: 180, tp1: 230, tp2: 260 }),
    makeCand({ instrument: "SOL", assetClass: "crypto", signalScore: 90, entry: 50, stop: 45, tp1: 60, tp2: 70 }),
    makeCand({ instrument: "GOLD", assetClass: "commodity", signalScore: 84, entry: 3000, stop: 2900, tp1: 3180, tp2: 3300 }),
  ];

  const out = selectEliteThreeTradeIdeas(candidates);
  assert.equal(out.ideas.length, 3);
  assert.equal(out.strongCount, 3);
  assert.equal(out.weakerCount, 0);
  // Diversity: BTC + ETH (2 crypto) + GOLD (1 commodity), skipping 3rd crypto SOL
  assert.deepEqual(
    out.ideas.map((i) => i.instrument),
    ["BTC", "ETH", "GOLD"],
  );
  assert.ok(out.assetClassesUsed.length >= 2);
  assert.equal(out.ideas[0].rrTp1, 1.5);
  assert.equal(out.ideas[0].headlineRrLabel, "R:R 1.50 (to TP1)");
  assert.equal(out.ideas[2].rrTp1, 1.8);
  assert.equal(out.ideas[2].headlineRrLabel, "R:R 1.80 (to TP1)");

  const check = verifyEliteBriefBeforeSend(out.ideas);
  assert.equal(check.ok, true);
  assert.equal(check.blocked, false);
});

test("Elite selector fills remaining slots with weaker-conviction real signals and discloses Chart AI conflict", () => {
  const candidates: EliteSignalCandidate[] = [
    makeCand({
      instrument: "STRK",
      assetClass: "crypto",
      direction: "LONG",
      conviction: "STRONG",
      signalScore: 95,
      scoreLabel: "LONG strong 5/0",
      chartAiDirection: "SHORT",
    }),
    makeCand({
      instrument: "NVDA",
      assetClass: "equity",
      direction: "LONG",
      conviction: "MODERATE",
      signalScore: 62,
      scoreLabel: "LONG moderate 4/1",
    }),
    makeCand({
      instrument: "EURUSD",
      assetClass: "fx",
      direction: "SHORT",
      entry: 1.1000,
      stop: 1.1100,
      tp1: 1.0850,
      tp2: 1.0750,
      conviction: "WEAK",
      signalScore: 48,
      scoreLabel: "SHORT weak 4/2",
    }),
  ];

  const out = selectEliteThreeTradeIdeas(candidates);
  assert.equal(out.ideas.length, 3);
  assert.equal(out.strongCount, 1);
  assert.equal(out.weakerCount, 2);
  assert.equal(out.ideas[0].weakerConviction, false);
  assert.equal(out.ideas[1].weakerConviction, true);
  assert.match(out.ideas[1].convictionLabel, /weaker conviction/);
  assert.equal(out.ideas[2].weakerConviction, true);
  assert.match(out.ideas[2].convictionLabel, /weaker conviction/);

  // Chart AI conflict disclosed on STRK
  assert.match(out.ideas[0].conflictLine || "", /Signals engine: LONG strong 5\/0 vs Chart AI: SHORT/);
  assert.match(out.ideas[0].conflictExplanation || "", /trend and momentum/i);

  // Renders cleanly into Elite HTML email
  const html = renderDailyBriefEmail(
    { headline: "Test Brief", summary: "Summary" },
    "Dec 8, 2026",
    { crypto: [], forex: [], metals: [], equities: [] },
    "elite",
    "test@example.com",
    out.ideas,
  );
  assert.match(html, /TRADE IDEA #1/);
  assert.match(html, /TRADE IDEA #2/);
  assert.match(html, /TRADE IDEA #3/);
  assert.match(html, /weaker conviction/);
  assert.match(html, /DIRECTION CONFLICT/);
});

test("Pre-send self-check blocks Elite send when count != 3 or required fields / R:R are invalid", () => {
  const logs: string[] = [];
  const logger = { error: (m: string) => logs.push(m) };

  // Fewer than 3 ideas
  const tooFew = verifyEliteBriefBeforeSend([makeCand({ instrument: "BTC" })], { logger });
  assert.equal(tooFew.blocked, true);
  assert.match(logs[0], /ELITE_SEND_BLOCKED/);

  // 3 ideas, one missing stop / mismatched R:R
  const validIdeas = selectEliteThreeTradeIdeas([
    makeCand({ instrument: "BTC", assetClass: "crypto" }),
    makeCand({ instrument: "GOLD", assetClass: "commodity" }),
    makeCand({ instrument: "NVDA", assetClass: "equity" }),
  ]).ideas;

  const badRr = validIdeas.map((idea, idx) => (idx === 1 ? { ...idea, rrTp1: 3.99 } : idea));
  const rrBlocked = verifyEliteBriefBeforeSend(badRr, { logger });
  assert.equal(rrBlocked.blocked, true);
  assert.ok(rrBlocked.reasons.some((r) => /differs from recomputed/.test(r)));
});

test("Expanded crypto universe includes 64 Hyperliquid majors with scorer support and k-scaling", () => {
  assert.equal(CRYPTO_SYMS.length, 64);
  assert.equal(HL_PERP_SYMS.length, 64);
  const mustHave = ["BTC", "ETH", "SOL", "DOGE", "XRP", "HYPE", "LINK", "AVAX", "ADA", "LTC", "STRK", "ZEC", "ENA", "BONK", "SHIB", "FLOKI", "NEIRO"];
  for (const sym of mustHave) {
    assert.ok(CRYPTO_SYMS.includes(sym), `missing ${sym} in CRYPTO_SYMS`);
    assert.equal(isHyperliquidScorerSupported(sym), true, `${sym} not scorer-supported`);
  }
  assert.equal(HL_TO_APP.kBONK, "BONK");
  assert.equal(HL_TO_APP.kSHIB, "SHIB");
  assert.equal(HL_SCALE_FACTORS.kBONK, 0.001);
});
