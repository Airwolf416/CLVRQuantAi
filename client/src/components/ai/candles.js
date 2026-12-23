import { useEffect, useState } from "react";
import { hyperliquidInfo } from "./useLiveQuotes.js";

// Real 1h candles from Hyperliquid's public API. Stocks, commodities and FX live
// on its "xyz" perp market. Anything not listed here or there has no chart.
export const HOUR = 3_600_000;

const XYZ = {
  ...Object.fromEntries("TSLA NVDA AAPL GOOGL META MSFT AMZN MSTR AMD PLTR COIN NFLX".split(" ").map((s) => [s, s])),
  XAU: "GOLD", XAG: "SILVER", WTI: "CL", CL: "CL", BRENT: "BRENTOIL", NATGAS: "NATGAS", COPPER: "COPPER", PLATINUM: "PLATINUM",
  GOLD: "GOLD", SILVER: "SILVER",
  EURUSD: "EUR", GBPUSD: "GBP", USDJPY: "JPY",
};
const CRYPTO = new Set("BTC ETH SOL WIF DOGE AVAX LINK ARB PEPE XRP BNB ADA DOT POL UNI AAVE NEAR SUI APT OP TIA SEI JUP ONDO RENDER INJ FET TAO PENDLE HBAR TRUMP HYPE".split(" "));
const THOUSANDS = new Set(["PEPE"]); // listed as kPEPE = 1000 units

export function symbolOf(asset) {
  return String(asset || "").toUpperCase().trim()
    .replace(/^XYZ:/, "").replace(/-PERP$/, "").replace(/\/USDT?$/, "").replace("/", "");
}

export function instrumentFor(asset) {
  const symbol = symbolOf(asset);
  if (CRYPTO.has(symbol)) return THOUSANDS.has(symbol) ? { coin: `k${symbol}`, scale: 0.001 } : { coin: symbol, scale: 1 };
  return XYZ[symbol] ? { coin: `xyz:${XYZ[symbol]}`, scale: 1 } : null;
}

// One shared store: however many charts show a symbol, it has at most one timer.
const cache = new Map();
const inFlight = new Set();
const listeners = new Map();
const timers = new Map();

async function load({ coin, scale }) {
  if (inFlight.has(coin)) return;
  inFlight.add(coin);
  try {
    const data = await hyperliquidInfo({ type: "candleSnapshot", req: { coin, interval: "1h", startTime: Date.now() - 200 * HOUR, endTime: Date.now() } });
    if (!Array.isArray(data) || !data.length) throw new Error("No candles");
    const candles = data.map((c) => ({ t: +c.t, o: c.o * scale, h: c.h * scale, l: c.l * scale, c: c.c * scale, v: c.v == null ? null : +c.v }));
    cache.set(coin, { candles, at: Date.now(), failed: false });
  } catch {
    cache.set(coin, { candles: [], at: null, ...cache.get(coin), failed: true });
  } finally {
    inFlight.delete(coin);
    listeners.get(coin)?.forEach((_, notify) => notify(cache.get(coin)));
  }
}

function schedule(instrument) {
  const { coin } = instrument;
  const wanted = [...(listeners.get(coin)?.values() || [])].filter(Boolean);
  const every = wanted.length ? Math.min(...wanted) : null;
  const current = timers.get(coin);
  if (current?.every === every) return;
  if (current) clearInterval(current.id);
  timers.delete(coin);
  if (every) timers.set(coin, { every, id: setInterval(() => { if (!document.hidden) load(instrument); }, every) });
}

// every = refresh interval in ms, or null to load once without polling.
export function useCandles(instrument, every) {
  const coin = instrument?.coin;
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!coin) return undefined;
    const notify = () => setVersion((v) => v + 1);
    if (!listeners.has(coin)) listeners.set(coin, new Map());
    listeners.get(coin).set(notify, every);
    const entry = cache.get(coin);
    if (!entry || Date.now() - (entry.at || 0) > (every || 60_000)) load(instrument);
    else notify();
    schedule(instrument);
    return () => { listeners.get(coin).delete(notify); schedule(instrument); };
  }, [coin, every]);
  return { entry: coin ? cache.get(coin) : undefined, retry: () => instrument && load(instrument) };
}

export function useInView(ref) {
  const [inView, setInView] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(([e]) => setInView(e.isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return inView;
}
