import test from "node:test";
import assert from "node:assert/strict";
import { buildMarketSessionContext } from "../lib/briefSchedule";
import {
  FORBIDDEN_INTERNAL_INSTRUCTION_PHRASES,
  checkRenderedBriefForLeakedInstructions,
  hasSubstantiveCommentaryText,
  isMissingPrice,
} from "../lib/briefPreSendGuards";
import { guardBriefCommentary } from "../lib/briefSnapshotGuards";
import {
  selectEliteThreeTradeIdeas,
  verifyEliteBriefBeforeSend,
  type EliteSignalCandidate,
} from "../lib/eliteBriefSelection";
import { renderDailyBriefEmail } from "../services/emailTemplates";
import type { BriefMarketData } from "../lib/briefMarketSnapshot";

// Dec 11, 2026 6:01 AM ET snapshot fixture reproducing all three observed bugs:
//   1. Leaked internal generation instructions from buildMarketSessionContext()
//   2. Empty / bias-only commentary sections (BTC, SOL, EUR/USD, USD/CAD)
//   3. Gold & Silver rows with N/A price paired with a change %
const DEC_11_DATE = new Date("2026-12-11T11:01:00.000Z"); // Fri Dec 11, 2026 6:01 AM ET
const DEC_11_TIME_ZONE = "America/Toronto" as const;

function makeDec11MarketData(): BriefMarketData {
  return {
    capturedAt: "2026-12-11T11:00:00.000Z",
    changeWindow: "Since the previous local 6:00 AM snapshot",
    crypto: [
      { symbol: "BTC/USD", price: "$91,420.00", priceValue: 91420, change: "+1.18%", changeNum: 1.18 },
      { symbol: "ETH/USD", price: "$3,185.50", priceValue: 3185.5, change: "+0.94%", changeNum: 0.94 },
      { symbol: "SOL/USD", price: "$188.40", priceValue: 188.4, change: "-0.75%", changeNum: -0.75 },
    ],
    forex: [
      { pair: "EUR/USD", price: "1.0842", priceValue: 1.0842, change: "-0.22%", changeNum: -0.22 },
      { pair: "USD/JPY", price: "160.8500", priceValue: 160.85, change: "+0.41%", changeNum: 0.41 },
      { pair: "USD/CAD", price: "1.4255", priceValue: 1.4255, change: "+0.14%", changeNum: 0.14 },
    ],
    metals: [
      // Reproduces the Dec 11 bug: Gold & Silver with N/A price + a change %
      { symbol: "Gold XAU/USD", price: "N/A", priceValue: NaN, change: "+0.85%", changeNum: 0.85 },
      { symbol: "Silver XAG/USD", price: "N/A", priceValue: NaN, change: "-1.12%", changeNum: -1.12 },
      { symbol: "WTI Crude Oil", price: "$81.90", priceValue: 81.9, change: "-0.64%", changeNum: -0.64 },
      { symbol: "Brent Crude Oil", price: "$87.80", priceValue: 87.8, change: "-0.58%", changeNum: -0.58 },
      { symbol: "Natural Gas", price: "$3.55", priceValue: 3.55, change: "+1.20%", changeNum: 1.2 },
    ],
    equities: [
      { symbol: "NVDA", price: "$131.40", priceValue: 131.4, change: "+1.45%", changeNum: 1.45 },
      { symbol: "AAPL", price: "$352.10", priceValue: 352.1, change: "+0.32%", changeNum: 0.32 },
    ],
  };
}

function makeDec11BriefJson() {
  return {
    headline: "Dollar Firms Ahead of US Session as Oil Softens and Crypto Holds Range",
    bias: "NEUTRAL",
    marketSentiment: "neutral",
    macroRegime: "NEUTRAL",
    macroRisk: "NORMAL",
    macroRiskNote: "No critical events within 48h",
    // Reproduces Dec 11 empty/bias-only sections (BTC, SOL, EUR/USD, USD/CAD)
    btc: "🟢 Bullish bias.",
    eth: "Ethereum holds steady above recent range support as spot flows stabilize ahead of the New York open. Watch liquidity around the opening bell for continuation. 🟢 Bullish bias.",
    sol: "Snapshot: $188.40 · Change -0.75% · 6:00 AM EST · Since the previous local 6:00 AM snapshot.",
    xau: "Gold attracts defensive flows on geopolitical caution. 🟡 Neutral bias.",
    xag: "Silver tracks bullion flows in light overnight volume. 🟡 Neutral bias.",
    oil: "WTI and Brent trade softer as supply-risk premiums ease following diplomatic headlines and softer refinery demand expectations. Traders remain focused on OPEC compliance and US inventory balances. 🟡 Neutral bias.",
    eurusd: "🟡 Neutral bias.",
    usdjpy: "USD/JPY stays firm as US-Japan yield differentials remain wide while traders monitor Ministry of Finance intervention rhetoric near recent highs. 🟡 Neutral bias.",
    usdcad: "🔴 Bearish bias. Snapshot: 1.4255 · Change +0.14%.",
    watchToday: [
      "Watch US Treasury yields into the North American cash open for DXY direction.",
    ],
    keyRisk: "Sudden headline volatility around central-bank commentary could whipsaw FX and energy.",
    topTrade: null,
    additionalTrades: [],
    riskLevel: "medium",
  };
}

function makeDec11EliteCandidates(): EliteSignalCandidate[] {
  return [
    {
      instrument: "BTC",
      assetClass: "crypto",
      direction: "LONG",
      entry: 91420,
      stop: 88420,
      tp1: 95920, // R:R = 4500 / 3000 = 1.50
      tp2: 98920, // R:R = 7500 / 3000 = 2.50
      conviction: "STRONG",
      signalScore: 91,
      scoreLabel: "LONG strong 5/0",
      reasoning: "BTC daily trend and momentum remain aligned above structural support.",
    },
    {
      instrument: "NVDA",
      assetClass: "equity",
      direction: "LONG",
      entry: 131.4,
      stop: 125.4,
      tp1: 140.4, // R:R = 9 / 6 = 1.50
      tp2: 146.4, // R:R = 15 / 6 = 2.50
      conviction: "STRONG",
      signalScore: 86,
      scoreLabel: "LONG strong 5/0",
      reasoning: "NVDA holds relative strength leadership across mega-cap tech.",
    },
    {
      instrument: "USD/JPY",
      assetClass: "fx",
      direction: "LONG",
      entry: 160.85,
      stop: 158.85,
      tp1: 163.85, // R:R = 3 / 2 = 1.50
      tp2: 165.85, // R:R = 5 / 2 = 2.50
      conviction: "STRONG",
      signalScore: 82,
      scoreLabel: "LONG strong 5/0",
      reasoning: "USD/JPY momentum stays constructive on wide real-yield spreads.",
    },
  ];
}

test("Item 2: pre-send guard triggers, blocks, and logs on a test render containing Dec 11 internal instructions", () => {
  const session = buildMarketSessionContext(DEC_11_DATE, DEC_11_TIME_ZONE);
  // Simulate the exact Dec 11 leaked email body that included session.text
  const leakedDec11Body = `<div>6:00 AM LOCAL MARKET BRIEF · America/Toronto\n${session.text}</div>`;

  const errorLogs: string[] = [];
  const guardResult = checkRenderedBriefForLeakedInstructions(leakedDec11Body, {
    logger: { error: (msg: string) => errorLogs.push(msg) },
    label: "dec11-elite:html",
  });

  assert.equal(guardResult.ok, false);
  assert.equal(guardResult.blocked, true);
  // All 5 forbidden phrases appear in the Dec 11 leaked session.text
  for (const phrase of FORBIDDEN_INTERNAL_INSTRUCTION_PHRASES) {
    assert.ok(
      guardResult.matchedPhrases.includes(phrase),
      `Expected guard to catch forbidden phrase "${phrase}"`,
    );
  }
  assert.equal(errorLogs.length, 1);
  assert.match(errorLogs[0], /BRIEF_SEND_BLOCKED_INTERNAL_INSTRUCTIONS/);
  assert.match(errorLogs[0], /Recipient local date/);
});

test("Items 1, 3, 4, 5: Dec 11 Elite Brief & Market Commentary render cleanly with 0 leaked instructions, 0 empty sections, 0 N/A-with-change rows, and 3 Elite ideas with exact R:R", () => {
  const session = buildMarketSessionContext(DEC_11_DATE, DEC_11_TIME_ZONE);
  const marketData = makeDec11MarketData();
  const briefJson = makeDec11BriefJson();

  // Verify helper classification on Dec 11 edge cases
  assert.equal(isMissingPrice("N/A", NaN), true);
  assert.equal(isMissingPrice("$91,420.00", 91420), false);
  assert.equal(hasSubstantiveCommentaryText("🟢 Bullish bias."), false);
  assert.equal(hasSubstantiveCommentaryText("Snapshot: $188.40 · Change -0.75%."), false);
  assert.equal(hasSubstantiveCommentaryText("🔴 Bearish bias. Snapshot: 1.4255 · Change +0.14%."), false);
  assert.equal(hasSubstantiveCommentaryText(briefJson.eth), true);

  // Run snapshot commentary guard (as dailyBrief.ts does)
  guardBriefCommentary(briefJson, marketData, DEC_11_TIME_ZONE, () => {});

  // Bias-only / snapshot-only / N/A-price sections must be emptied by the guard
  assert.equal(briefJson.btc, "");
  assert.equal(briefJson.sol, "");
  assert.equal(briefJson.eurusd, "");
  assert.equal(briefJson.usdcad, "");
  assert.equal(briefJson.xau, "");
  assert.equal(briefJson.xag, "");
  // Substantive sections with valid prices must remain
  assert.ok(hasSubstantiveCommentaryText(briefJson.eth));
  assert.ok(hasSubstantiveCommentaryText(briefJson.oil));
  assert.ok(hasSubstantiveCommentaryText(briefJson.usdjpy));

  // Build 3 Elite ideas and confirm R:R to TP1 / TP2 math is unchanged
  const eliteSelection = selectEliteThreeTradeIdeas(makeDec11EliteCandidates());
  assert.equal(eliteSelection.ideas.length, 3);
  for (const idea of eliteSelection.ideas) {
    assert.equal(idea.rrTp1, 1.5);
    assert.equal(idea.rrTp2, 2.5);
  }
  const eliteCheck = verifyEliteBriefBeforeSend(eliteSelection.ideas);
  assert.equal(eliteCheck.ok, true);
  assert.equal(eliteCheck.blocked, false);

  // Render BOTH emails from the Dec 11 snapshot data (even if a legacy caller passes session.text!)
  const eliteHtml = renderDailyBriefEmail(
    briefJson,
    "Friday, December 11, 2026",
    marketData,
    "elite",
    "elite@example.com",
    eliteSelection.ideas,
    "",
    session.text, // intentionally pass leaked session.text to prove renderer ignores it
    { timeZone: DEC_11_TIME_ZONE, sentAt: "2026-12-11T11:01:00.000Z" },
  );

  const marketCommentaryHtml = renderDailyBriefEmail(
    briefJson,
    "Friday, December 11, 2026",
    marketData,
    "free",
    "subscriber@example.com",
    [],
    "",
    session.text,
    { timeZone: DEC_11_TIME_ZONE, sentAt: "2026-12-11T11:01:00.000Z" },
  );

  for (const [label, html] of [
    ["Elite Brief", eliteHtml],
    ["Market Commentary", marketCommentaryHtml],
  ] as const) {
    // 1. No internal instructions
    const leak = checkRenderedBriefForLeakedInstructions(html, { label });
    assert.equal(leak.ok, true, `${label} leaked internal instructions: ${leak.matchedPhrases.join(", ")}`);
    assert.equal(leak.blocked, false);

    // 2. No empty / bias-only commentary headings (BTC, SOL, EUR/USD, USD/CAD)
    assert.doesNotMatch(html, /Bitcoin \(BTC\/USD\)/, `${label} must omit empty BTC commentary heading`);
    assert.doesNotMatch(html, /Solana \(SOL\/USD\)/, `${label} must omit empty SOL commentary heading`);
    assert.doesNotMatch(html, />€ EUR\/USD</, `${label} must omit empty EUR/USD commentary heading`);
    assert.doesNotMatch(html, />\$ USD\/CAD</, `${label} must omit empty USD/CAD commentary heading`);

    // Substantive sections must still be present
    assert.match(html, /Ethereum \(ETH\/USD\)/);
    assert.match(html, /Oil &amp; Energy/);
    assert.match(html, />¥ USD\/JPY</);

    // 3. No N/A price with a change % (Gold & Silver omitted from table and commentary)
    assert.doesNotMatch(html, /Gold XAU\/USD/, `${label} must omit Gold N/A price row`);
    assert.doesNotMatch(html, /Silver XAG\/USD/, `${label} must omit Silver N/A price row`);
    assert.doesNotMatch(html, /Gold \(XAU\/USD\)/, `${label} must omit Gold N/A commentary`);
    assert.doesNotMatch(html, /Silver \(XAG\/USD\)/, `${label} must omit Silver N/A commentary`);
    assert.doesNotMatch(html, />N\/A</i, `${label} must not render N/A price cells`);
  }

  // 4. Elite Brief still has exactly 3 trade ideas with R:R to TP1 and R:R to TP2 unchanged
  assert.match(eliteHtml, /TRADE IDEA #1/);
  assert.match(eliteHtml, /TRADE IDEA #2/);
  assert.match(eliteHtml, /TRADE IDEA #3/);
  assert.doesNotMatch(eliteHtml, /TRADE IDEA #4/);
  assert.equal(eliteHtml.match(/R:R to TP1: 1\.50:1/g)?.length, 3);
  assert.equal(eliteHtml.match(/R:R to TP2: 2\.50:1/g)?.length, 3);
});
