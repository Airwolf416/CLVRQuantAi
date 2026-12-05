export type DailyBar = { t: number; h: number; l: number; c: number };
export type Direction = "LONG" | "SHORT" | null;

const valid = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const average = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function standardDeviation(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = average(values)!;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
}

function wilderAtrValues(bars: DailyBar[], period = 14): number[] {
  const ranges: number[] = [];
  for (let index = 1; index < bars.length; index++) {
    const current = bars[index];
    const previous = bars[index - 1];
    if (![current.h, current.l, current.c, previous.c].every(valid)) continue;
    ranges.push(Math.max(current.h - current.l, Math.abs(current.h - previous.c), Math.abs(current.l - previous.c)));
  }
  if (ranges.length < period) return [];
  let atr = average(ranges.slice(0, period))!;
  const values = [atr];
  for (const range of ranges.slice(period)) {
    atr = (atr * (period - 1) + range) / period;
    values.push(atr);
  }
  return values;
}

export function calculateAlphaAsset(
  symbol: string,
  inputBars: DailyBar[],
  direction: Direction = null,
  options: {
    stopMult?: number;
    targetMultiples?: number[];
    livePrice?: number | null;
    entryZone?: number | null;
    regimeConflict?: boolean;
    atr50Average?: number | null;
  } = {},
) {
  const bars = inputBars.filter(bar => valid(bar.h) && valid(bar.l) && valid(bar.c)).sort((a, b) => a.t - b.t);
  const closes = bars.map(bar => bar.c);
  const price = valid(options.livePrice) ? options.livePrice : null;
  const previousClose = closes.at(-2) ?? null;
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) returns.push(closes[i] / closes[i - 1] - 1);
  const atrValues = wilderAtrValues(bars);
  const atr = atrValues.at(-1) ?? null;
  const atr50Average = average(atrValues.slice(-50));
  const supportBars = bars.slice(-30);
  const support = supportBars.length ? Math.min(...supportBars.map(bar => bar.l)) : null;
  const resistance = supportBars.length ? Math.max(...supportBars.map(bar => bar.h)) : null;
  const yearBars = bars.slice(-252);
  const high52Week = yearBars.length ? Math.max(...yearBars.map(bar => bar.h)) : null;
  const low52Week = yearBars.length ? Math.min(...yearBars.map(bar => bar.l)) : null;
  const ma = (period: number) => closes.length >= period ? average(closes.slice(-period)) : null;
  const ma20 = ma(20), ma50 = ma(50), ma200 = ma(200);
  const rsiChanges = closes.slice(1).map((close, index) => close - closes[index]);
  let averageGain = average(rsiChanges.slice(0, 14).map(value => Math.max(value, 0)));
  let averageLoss = average(rsiChanges.slice(0, 14).map(value => Math.max(-value, 0)));
  for (const change of rsiChanges.slice(14)) {
    averageGain = (averageGain! * 13 + Math.max(change, 0)) / 14;
    averageLoss = (averageLoss! * 13 + Math.max(-change, 0)) / 14;
  }
  const rsi14 = rsiChanges.length < 14 ? null
    : averageGain === 0 && averageLoss === 0 ? 50
      : averageLoss === 0 ? 100
        : averageGain === 0 ? 0 : 100 - 100 / (1 + averageGain! / averageLoss!);
  const stopMult = options.stopMult ?? 1;
  const targetMultiples = options.targetMultiples ?? [1.5, 2.5, 4];
  let stop: number | null = null, risk: number | null = null;
  if (price && atr && direction === "LONG" && support) {
    stop = support - atr * stopMult;
    risk = price - stop;
  } else if (price && atr && direction === "SHORT" && resistance) {
    stop = resistance + atr * stopMult;
    risk = stop - price;
  }
  const targets = risk && price && direction
    ? targetMultiples.map(mult => price + (direction === "LONG" ? 1 : -1) * risk! * mult)
    : [];
  const structuralReward = price && direction
    ? direction === "LONG" && resistance && resistance > price
      ? resistance - price
      : direction === "SHORT" && support && support < price
        ? price - support
        : null
    : null;
  const trendPrice = closes.at(-1) ?? null;
  const trend = trendPrice && ma50 && ma200
    ? trendPrice > ma50 && ma50 > ma200 ? "Bullish"
      : trendPrice < ma50 && ma50 < ma200 ? "Bearish" : "Mixed"
    : "N/A";
  const annualizedVol = (days: number) => {
    const sample = returns.slice(-days);
    const deviation = standardDeviation(sample);
    return deviation == null ? null : deviation * Math.sqrt(252);
  };
  const aligned = direction === "LONG" ? trend === "Bullish" : direction === "SHORT" ? trend === "Bearish" : false;
  const nearEntry = price != null && atr != null && valid(options.entryZone)
    && Math.abs(price - options.entryZone) <= 0.5 * atr;
  const status = !price ? "WAIT PRICE"
    : !atr || (atr50Average != null && atr > atr50Average * 2) ? "WAIT ATR"
      : !support || !resistance ? "WAIT SUPPORT"
        : !direction ? "WAIT SIGNAL"
          : options.regimeConflict ? "REGIME CONFLICT"
            : trend === "N/A" ? "WAIT HISTORY"
              : !aligned ? "TREND CONFLICT"
                : !valid(options.entryZone) ? "WAIT ENTRY"
                  : nearEntry ? "READY" : "WAIT ENTRY";
  return {
    symbol, price, previousClose,
    dayChange: price != null && previousClose ? price - previousClose : null,
    dayChangePct: price != null && previousClose ? (price / previousClose - 1) * 100 : null,
    atr14: atr, rsi14, ma20, ma50, ma200, trend,
    realizedVol30: annualizedVol(30), realizedVol90: annualizedVol(90),
    support, resistance, supportBars: supportBars.length, supportLimited: supportBars.length < 30,
    high52Week, low52Week,
    direction, stop, risk, targets,
    rrTargets: targets.map(target => risk ? Math.abs(target - price!) / risk : null),
    rrStructural: structuralReward != null && risk ? structuralReward / risk : null,
    status,
    statusReason: ({
      "WAIT PRICE": "A current price is required.",
      "WAIT ATR": "ATR history is missing or volatility exceeds twice its recent average.",
      "WAIT SUPPORT": "Structural support and resistance are required.",
      "WAIT SIGNAL": "No active directional signal exists; market readings alone are not a trade setup.",
      "REGIME CONFLICT": "The active signal conflicts with the market regime.",
      "WAIT HISTORY": "More history is needed to establish the trend.",
      "TREND CONFLICT": "The signal direction does not align with the observed trend.",
      "WAIT ENTRY": "A valid entry is required and price must be within half an ATR of it.",
      "READY": "The active signal aligns with trend and price is within half an ATR of entry.",
    } as Record<string, string>)[status],
    updatedAt: bars.at(-1)?.t ?? null,
    disclaimer: "Levels are informational, not financial advice.",
  };
}
