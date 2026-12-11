// Shared deterministic math & pre-render self-check for Chart AI swing calls.
// Used on BOTH the server (before persisting/returning) and the client (before
// rendering any swing call card).

export const WIDE_STOP_THRESHOLD_PCT = 20;
export const RR_MISMATCH_TOLERANCE = 0.05;

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function round2(value) {
  return Math.round(value * 100) / 100;
}

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function formatSignedPct(pct) {
  if (!Number.isFinite(pct)) return null;
  const rounded = round1(pct);
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)}%`;
}

/**
 * Derive exact R:R and signed % distances from the displayed entry, stop, and
 * take-profit numbers in a Chart AI swing call.
 *
 * Formulas:
 *   risk = |stop - entry|
 *   reward(TP_i) = |TP_i - entry|
 *   R:R(TP_i) = reward(TP_i) / risk
 *   distance_pct(level) = ((level - entry) / entry) * 100
 */
export function computeChartAiLevelMetrics(analysis, options = {}) {
  const wideStopThresholdPct = Number.isFinite(options.wideStopThresholdPct)
    ? options.wideStopThresholdPct
    : WIDE_STOP_THRESHOLD_PCT;

  const entryPrice = toFiniteNumber(analysis?.entry?.price ?? analysis?.entry_price);
  const stopLoss = toFiniteNumber(analysis?.stop_loss);
  const rawTps = Array.isArray(analysis?.take_profits) ? analysis.take_profits : [];

  const risk =
    entryPrice !== null && entryPrice > 0 && stopLoss !== null
      ? Math.abs(stopLoss - entryPrice)
      : null;

  const stopDistancePct =
    entryPrice !== null && entryPrice > 0 && stopLoss !== null
      ? round1(((stopLoss - entryPrice) / entryPrice) * 100)
      : null;

  const stopDistanceLabel =
    stopDistancePct !== null ? `stop ${formatSignedPct(stopDistancePct)} from entry` : null;

  const wideStop =
    stopDistancePct !== null && Math.abs(stopDistancePct) > wideStopThresholdPct;

  const wideStopWarning = wideStop ? "wide stop — small size required" : null;

  const takeProfits = rawTps.map((tp, idx) => {
    const level = toFiniteNumber(tp?.level) ?? idx + 1;
    const price = toFiniteNumber(tp?.price);
    const reward =
      entryPrice !== null && entryPrice > 0 && price !== null
        ? Math.abs(price - entryPrice)
        : null;
    const rrRaw =
      risk !== null && risk > 0 && reward !== null ? reward / risk : null;
    const rr = rrRaw !== null ? round2(rrRaw) : null;
    const distancePct =
      entryPrice !== null && entryPrice > 0 && price !== null
        ? round1(((price - entryPrice) / entryPrice) * 100)
        : null;
    const distanceLabel =
      distancePct !== null ? `TP${level} ${formatSignedPct(distancePct)}` : null;

    return {
      ...tp,
      level,
      price,
      rr,
      rr_raw: rrRaw,
      distance_pct: distancePct,
      distance_label: distanceLabel,
    };
  });

  const tpByLevel = (lvl, fallbackIdx) =>
    takeProfits.find((tp) => tp.level === lvl) ?? takeProfits[fallbackIdx] ?? null;

  const rrTp1 = tpByLevel(1, 0)?.rr ?? null;
  const rrTp2 = tpByLevel(2, 1)?.rr ?? null;
  const rrTp3 = tpByLevel(3, 2)?.rr ?? null;
  const headlineRrLabel =
    rrTp1 !== null ? `R:R ${rrTp1.toFixed(2)} (to TP1)` : null;

  return {
    entry_price: entryPrice,
    stop_loss: stopLoss,
    risk,
    stop_distance_pct: stopDistancePct,
    stop_distance_label: stopDistanceLabel,
    wide_stop: wideStop,
    wide_stop_warning: wideStopWarning,
    wide_stop_threshold_pct: wideStopThresholdPct,
    take_profits: takeProfits,
    rr_tp1: rrTp1,
    rr_tp2: rrTp2,
    rr_tp3: rrTp3,
    risk_reward: rrTp1,
    headline_rr_label: headlineRrLabel,
  };
}

/**
 * Recompute and attach authoritative R:R, signed level distances, and wide-stop
 * flags to a Chart AI analysis object before persistence/rendering.
 */
export function applyChartAiSwingMath(analysis, options = {}) {
  if (!analysis || typeof analysis !== "object") return analysis;
  const dir = String(analysis.direction || "").toLowerCase();
  if (dir === "no_trade") {
    return {
      ...analysis,
      risk_reward: null,
      rr_tp1: null,
      rr_tp2: null,
      rr_tp3: null,
      headline_rr_label: null,
      stop_distance_pct: null,
      stop_distance_label: null,
      wide_stop: false,
      wide_stop_warning: null,
    };
  }

  const metrics = computeChartAiLevelMetrics(analysis, options);
  const warnings = Array.isArray(analysis.warnings) ? [...analysis.warnings] : [];
  if (metrics.wide_stop_warning && !warnings.includes(metrics.wide_stop_warning)) {
    warnings.push(metrics.wide_stop_warning);
  }

  const modelReportedRr = toFiniteNumber(analysis.risk_reward);
  const next = {
    ...analysis,
    take_profits: metrics.take_profits.map(({ rr_raw, ...tp }) => tp),
    rr_tp1: metrics.rr_tp1,
    rr_tp2: metrics.rr_tp2,
    rr_tp3: metrics.rr_tp3,
    risk_reward: metrics.risk_reward,
    headline_rr_label: metrics.headline_rr_label,
    stop_distance_pct: metrics.stop_distance_pct,
    stop_distance_label: metrics.stop_distance_label,
    wide_stop: metrics.wide_stop,
    wide_stop_warning: metrics.wide_stop_warning,
    wide_stop_threshold_pct: metrics.wide_stop_threshold_pct,
    warnings,
  };

  if (
    modelReportedRr !== null &&
    metrics.rr_tp1 !== null &&
    Math.abs(modelReportedRr - metrics.rr_tp1) > RR_MISMATCH_TOLERANCE
  ) {
    next.model_reported_rr = modelReportedRr;
  }

  return next;
}

/**
 * Mandatory pre-render self-check: recomputes R:R from the displayed
 * entry/stop/TP values and blocks output (logging the mismatch) if any
 * displayed R:R differs from the recomputed value by more than tolerance (0.05).
 */
export function verifyChartAiSwingCallBeforeRender(analysis, options = {}) {
  const tolerance = Number.isFinite(options.tolerance)
    ? options.tolerance
    : RR_MISMATCH_TOLERANCE;
  const logger = options.logger ?? console;

  if (!analysis || typeof analysis !== "object") {
    return { ok: true, blocked: false, mismatches: [], recomputed: null };
  }

  const dir = String(analysis.direction || "").toLowerCase();
  if (dir !== "long" && dir !== "short") {
    return { ok: true, blocked: false, mismatches: [], recomputed: null };
  }

  const recomputed = computeChartAiLevelMetrics(analysis, options);
  const mismatches = [];

  if (recomputed.risk === null || recomputed.risk <= 0) {
    mismatches.push({
      field: "risk",
      displayed: null,
      recomputed: recomputed.risk,
      diff: null,
      message: "Invalid entry or stop loss (risk must be > 0)",
    });
  } else {
    const checkField = (field, displayedRaw, expected) => {
      if (expected === null) return;
      const displayed = toFiniteNumber(displayedRaw);
      if (displayed === null) {
        mismatches.push({
          field,
          displayed: displayedRaw ?? null,
          recomputed: expected,
          diff: null,
          message: `${field} is missing (expected ${expected.toFixed(2)})`,
        });
        return;
      }
      const diff = Math.abs(displayed - expected);
      if (diff > tolerance) {
        mismatches.push({
          field,
          displayed,
          recomputed: expected,
          diff: round2(diff),
          message: `${field} displayed ${displayed.toFixed(2)} differs from recomputed ${expected.toFixed(2)} by ${diff.toFixed(2)} (> ${tolerance})`,
        });
      }
    };

    checkField("risk_reward", analysis.risk_reward, recomputed.rr_tp1);
    if (analysis.rr_tp1 !== undefined) {
      checkField("rr_tp1", analysis.rr_tp1, recomputed.rr_tp1);
    }
    if (analysis.rr_tp2 !== undefined && recomputed.rr_tp2 !== null) {
      checkField("rr_tp2", analysis.rr_tp2, recomputed.rr_tp2);
    }
    if (analysis.rr_tp3 !== undefined && recomputed.rr_tp3 !== null) {
      checkField("rr_tp3", analysis.rr_tp3, recomputed.rr_tp3);
    }

    const rawTps = Array.isArray(analysis.take_profits) ? analysis.take_profits : [];
    for (let i = 0; i < rawTps.length; i += 1) {
      const tp = rawTps[i];
      const expectedTp = recomputed.take_profits[i];
      if (tp && tp.rr !== undefined && expectedTp?.rr !== null) {
        checkField(`take_profits[${i}].rr`, tp.rr, expectedTp.rr);
      }
    }
  }

  if (mismatches.length > 0) {
    const assetLabel = analysis.detected_asset || "UNKNOWN";
    const summary = mismatches.map((m) => m.message).join("; ");
    if (logger && typeof logger.error === "function") {
      logger.error(
        `[chart-ai] RR_SELF_CHECK_BLOCKED asset=${assetLabel} direction=${dir} mismatches=${summary}`,
      );
    }
    return {
      ok: false,
      blocked: true,
      reason: `Blocked swing call render: R:R self-check mismatch (${summary})`,
      mismatches,
      recomputed,
    };
  }

  return {
    ok: true,
    blocked: false,
    mismatches: [],
    recomputed,
  };
}
