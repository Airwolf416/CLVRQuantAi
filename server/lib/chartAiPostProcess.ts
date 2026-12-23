// Unified post-processing pipeline for Chart AI swing calls.
// Runs before persistence and before HTTP response in POST /api/chart-ai/analyze:
//   1. Recomputes exact R:R per TP (TP1/TP2/TP3), headline R:R = TP1,
//      signed stop/TP % distances from entry, and >20% wide-stop flag.
//   2. Runs the mandatory pre-render R:R self-check (blocks on >0.05 mismatch).
//   3. Verifies & cross-checks token unlock claims against named sources.
//   4. Verifies historical price/move claims against live platform daily candles.
//   5. Checks direction conflict against the platform's own signals engine.

import {
  applyChartAiSwingMath,
  verifyChartAiSwingCallBeforeRender,
} from "../../shared/chartAiSwingGuards.js";
import {
  fetchVerifiedTokenUnlock,
  normalizeCryptoSymbol,
  reconcileNarrativeUnlockClaims,
  type TokenUnlockConsensus,
} from "./chartAiTokenUnlocks";
import {
  fetchHyperliquidDailyCandles,
  verifyHistoricalPriceClaims,
  type DailyCandle,
  type HistoricalClaimCheck,
} from "./chartAiHistoryVerifier";
import {
  buildEngineConflict,
  fetchPlatformEngineSignal,
  type EngineSignalVerdict,
} from "./chartAiEngineConflict";

export interface FinalizeChartAiOptions {
  assetHint?: string | null;
  dailyCandles?: DailyCandle[] | null;
  tokenUnlock?: TokenUnlockConsensus | null;
  engineSignal?: EngineSignalVerdict | null;
  skipLiveFetch?: boolean;
  fetcher?: typeof fetch;
  logger?: Pick<Console, "error" | "warn">;
}

export interface FinalizeChartAiResult {
  analysis: any;
  blocked: boolean;
  blockReason: string | null;
  selfCheck: ReturnType<typeof verifyChartAiSwingCallBeforeRender>;
}

const KNOWN_NON_CRYPTO = new Set([
  "NVDA", "TSLA", "AAPL", "MSFT", "META", "MSTR", "COIN", "PLTR", "AMZN", "GOOGL", "AMD",
  "SPY", "QQQ", "XAU", "XAG", "CL", "SILVER", "NATGAS", "COPPER", "BRENTOIL",
  "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD",
]);

function isLikelyCryptoSymbol(symbol: string): boolean {
  const sym = normalizeCryptoSymbol(symbol);
  if (!sym || sym === "UNKNOWN") return false;
  if (KNOWN_NON_CRYPTO.has(sym)) return false;
  return true;
}

export async function finalizeChartAiAnalysis(
  rawAnalysis: any,
  options: FinalizeChartAiOptions = {},
): Promise<FinalizeChartAiResult> {
  const logger = options.logger ?? console;
  const resolvedSymbol = normalizeCryptoSymbol(
    String(options.assetHint || rawAnalysis?.detected_asset || ""),
  );

  // 1. Recompute authoritative R:R, signed distances, and wide-stop warning
  let analysis = applyChartAiSwingMath(rawAnalysis);

  // 2. Mandatory pre-render self-check (tolerance 0.05)
  const selfCheck = verifyChartAiSwingCallBeforeRender(analysis, { logger });
  if (selfCheck.blocked) {
    return {
      analysis,
      blocked: true,
      blockReason: selfCheck.reason || "R:R self-check mismatch",
      selfCheck,
    };
  }

  // Gather live evidence if not already provided
  let dailyCandles: DailyCandle[] = options.dailyCandles ?? [];
  let tokenUnlock: TokenUnlockConsensus | null = options.tokenUnlock ?? null;
  let engineSignal: EngineSignalVerdict | null = options.engineSignal ?? null;

  if (!options.skipLiveFetch && resolvedSymbol && isLikelyCryptoSymbol(resolvedSymbol)) {
    const [fetchedCandles, fetchedUnlock] = await Promise.all([
      dailyCandles.length > 0
        ? Promise.resolve(dailyCandles)
        : fetchHyperliquidDailyCandles(resolvedSymbol, 120, options.fetcher).catch(() => []),
      tokenUnlock
        ? Promise.resolve(tokenUnlock)
        : fetchVerifiedTokenUnlock(resolvedSymbol, { fetcher: options.fetcher }).catch(() => null),
    ]);
    dailyCandles = fetchedCandles;
    tokenUnlock = fetchedUnlock;

    if (!engineSignal) {
      engineSignal = await fetchPlatformEngineSignal(resolvedSymbol, {
        candles: dailyCandles,
        fetcher: options.fetcher,
      }).catch(() => null);
    }
  }

  // 3. Token-unlock verification & source cross-check
  analysis = reconcileNarrativeUnlockClaims(analysis, tokenUnlock);

  // 4. Historical price claim verification against live platform candles
  const historicalChecks: HistoricalClaimCheck[] = [];
  if (typeof analysis.reasoning === "string" && analysis.reasoning.trim()) {
    const res = verifyHistoricalPriceClaims(analysis.reasoning, dailyCandles);
    analysis.reasoning = res.text;
    historicalChecks.push(...res.checks);
  }
  if (typeof analysis.news_context === "string" && analysis.news_context.trim()) {
    const res = verifyHistoricalPriceClaims(analysis.news_context, dailyCandles);
    analysis.news_context = res.text;
    historicalChecks.push(...res.checks);
  }
  if (historicalChecks.length > 0) {
    analysis.historical_claims = historicalChecks;
    const unverifiedCount = historicalChecks.filter((c) => !c.verified).length;
    if (unverifiedCount > 0) {
      if (!Array.isArray(analysis.warnings)) analysis.warnings = [];
      const w = `${unverifiedCount} historical price claim${unverifiedCount > 1 ? "s" : ""} marked unverified against candle data`;
      if (!analysis.warnings.includes(w)) analysis.warnings.push(w);
    }
  }

  // 5. Platform signals-engine direction conflict disclosure
  const conflict = buildEngineConflict(analysis.direction, engineSignal);
  if (conflict) {
    analysis.engine_conflict = conflict;
    if (conflict.conflict) {
      if (!Array.isArray(analysis.warnings)) analysis.warnings = [];
      const w = `Direction conflict: ${conflict.engine_label} vs Chart AI ${conflict.chart_direction}`;
      if (!analysis.warnings.includes(w)) analysis.warnings.push(w);
    }
  }

  return {
    analysis,
    blocked: false,
    blockReason: null,
    selfCheck,
  };
}
