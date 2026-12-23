import { useEffect, useState } from "react";

export const LIVE_SYMBOLS = ["BTC", "ETH", "HYPE"];
// Main perps, and Hyperliquid's "xyz" market for stocks, commodities and FX.
const POLL_MS = { "": 5000, xyz: 15_000 };

export async function hyperliquidInfo(body) {
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Hyperliquid ${res.status}`);
  return res.json();
}

// Perp mark price and 24h change from one public source, so the price rows, chart
// headers and price tags agree. Change is null when there is no previous-day price.
export function parseQuotes([meta, contexts], at) {
  const quotes = {};
  meta.universe.forEach((asset, i) => {
    const price = Number(contexts[i]?.markPx);
    if (!(price > 0)) return;
    const previous = Number(contexts[i]?.prevDayPx);
    quotes[asset.name] = { price, chg: previous > 0 ? ((price - previous) / previous) * 100 : null, at };
  });
  return quotes;
}

// One shared poll per market, however many components read it.
const stores = {};
const storeFor = (dex) => (stores[dex] ||= { state: { quotes: {}, at: null, failed: false }, listeners: new Set(), timer: null, busy: false });

async function load(dex) {
  const store = storeFor(dex);
  if (store.busy || document.hidden) return;
  store.busy = true;
  try {
    const data = await hyperliquidInfo({ type: "metaAndAssetCtxs", ...(dex ? { dex } : {}) });
    const at = Date.now();
    // A symbol missing from this response keeps its last quote, which then ages.
    store.state = { quotes: { ...store.state.quotes, ...parseQuotes(data, at) }, at, failed: false };
  } catch {
    store.state = { ...store.state, failed: true };
  } finally {
    store.busy = false;
    store.listeners.forEach((notify) => notify(store.state));
  }
}

export function useDexQuotes(dex) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (dex == null) return undefined;
    const store = storeFor(dex);
    const notify = () => setVersion((v) => v + 1);
    store.listeners.add(notify);
    if (!store.timer) {
      load(dex);
      store.timer = setInterval(() => load(dex), POLL_MS[dex]);
    } else notify();
    return () => {
      store.listeners.delete(notify);
      if (!store.listeners.size) { clearInterval(store.timer); store.timer = null; }
    };
  }, [dex]);
  return dex == null ? { quotes: {}, at: null, failed: false } : storeFor(dex).state;
}

export default function useLiveQuotes() {
  return useDexQuotes("");
}
