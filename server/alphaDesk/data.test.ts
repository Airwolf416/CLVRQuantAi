import test from "node:test";
import assert from "node:assert/strict";
import { calculateAlignedReturnCorrelation, calculateChaikinMoneyFlow } from "./data";

test("FX futures CMF reports directional volume and supports inverted quote pairs", () => {
  const bars = [
    { t: 1, o: 100, h: 110, l: 90, c: 100, v: 100 },
    { t: 2, o: 100, h: 110, l: 90, c: 110, v: 100 },
  ];
  assert.equal(calculateChaikinMoneyFlow(bars).netSharePct, 100);
  assert.equal(calculateChaikinMoneyFlow(bars, 30, true).netSharePct, -100);
  assert.equal(calculateChaikinMoneyFlow(bars).observations, 1);
});

test("money-flow proxy is unavailable rather than fabricated when volume is absent", () => {
  const bars = [
    { t: 1, o: 100, h: 110, l: 90, c: 100, v: 0 },
    { t: 2, o: 100, h: 110, l: 90, c: 110, v: 0 },
  ];
  const result = calculateChaikinMoneyFlow(bars);
  assert.equal(result.netSharePct, null);
  assert.equal(result.observations, 0);
});

test("correlation compares returns over adjacent dates shared by both histories", () => {
  const start = Date.UTC(2026, 0, 1);
  const dates = [0, 1, 2, 3, 4, 5].map(day => start + day * 86_400_000);
  const a = dates.map((t, i) => ({ t, h: 100 + i, l: 98 + i, c: 100 + i }));
  const b = dates.map((t, i) => ({ t, h: 200 + i * 2, l: 198 + i * 2, c: 200 + i * 2 }));
  assert.equal(calculateAlignedReturnCorrelation(a, b, 5), 1);
});

test("correlation omits mismatched sessions instead of pairing one-day and multi-day returns", () => {
  const dates = [1, 2, 3].map(day => Date.UTC(2026, 0, day));
  const a = dates.map((t, i) => ({ t, h: 101 + i, l: 99 + i, c: 100 + i }));
  const b = [dates[0], dates[2]].map((t, i) => ({ t, h: 202 + i, l: 198 + i, c: 200 + i }));
  assert.equal(calculateAlignedReturnCorrelation(a, b, 3), null);
});
