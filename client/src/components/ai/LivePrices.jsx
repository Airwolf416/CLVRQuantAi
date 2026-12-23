import { useEffect, useRef, useState } from "react";
import { LIVE_SYMBOLS } from "./useLiveQuotes.js";

const ICONS = { BTC: ["₿", "#f7931a"], ETH: ["Ξ", "#627eea"], HYPE: ["H", "#1f9e86"] };
const STALE_MS = 15_000;

export const formatPrice = (n) => "$" + n.toLocaleString("en-US", {
  minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : 2,
});

// Returns a flash class that restarts on every price change.
export function useTick(price, key) {
  const previous = useRef({ key, price });
  const [tick, setTick] = useState({ dir: null, n: 0, key });
  useEffect(() => {
    const last = previous.current;
    if (price && last.price && last.key === key && price !== last.price) {
      const dir = price > last.price ? "up" : "down";
      setTick((t) => ({ dir, n: t.n + 1, key }));
    }
    previous.current = { key, price };
  }, [price, key]);
  return tick.key === key ? tick : { dir: null, n: 0 };
}

function PriceRow({ symbol, quote, selected, onSelect }) {
  const tick = useTick(quote?.price, symbol);
  const [icon, color] = ICONS[symbol];
  const chg = quote?.chg ?? null;
  const detail = `ti-quote-${symbol}`;
  return (
    <button type="button" className="ti-price-row" aria-pressed={selected} aria-label={`Show ${symbol} chart`} aria-describedby={detail}
      onClick={() => onSelect(symbol)} data-testid={`row-live-price-${symbol}`}>
      <span className="ti-coin" style={{ background: color }} aria-hidden="true">{icon}</span>
      <span className="ti-symbol">{symbol}</span>
      <span id={detail} style={{ display: "contents" }}>
        <span key={tick.n} className={`ti-price${tick.dir ? ` ti-tick-${tick.dir}` : ""}`}>{quote ? formatPrice(quote.price) : "—"}</span>
        <span className={`ti-change ${chg == null ? "ti-dim" : chg >= 0 ? "ti-up" : "ti-down"}`}>
          {chg == null ? "—" : `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}% ${chg >= 0 ? "▲" : "▼"}`}
        </span>
      </span>
    </button>
  );
}

export default function LivePrices({ feed, selected, onSelect }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);

  const age = feed.at ? Math.max(0, Math.round((now - feed.at) / 1000)) : null;
  const stale = age != null && age * 1000 > STALE_MS;
  const label = age == null ? (feed.failed ? "Prices unavailable" : "Waiting for prices")
    : stale ? `Stale · updated ${age}s ago` : age < 3 ? "Updated just now" : `Updated ${age}s ago`;

  return (
    <section aria-label="Live prices">
      <div className="ti-section-head" style={{ marginBottom: 8 }}>
        <span className="ti-caps" style={{ color: "var(--ti-gold)" }}>
          <span className={`ti-dot${age == null || stale ? " ti-dot--off" : ""}`} />{stale ? "Last prices" : "Live prices"}
        </span>
        <span style={{ fontSize: 11, color: stale ? "var(--ti-warn)" : "var(--ti-muted)" }}>{label}</span>
      </div>
      <div className={`ti-card ti-prices${stale ? " ti-stale" : ""}`}>
        {LIVE_SYMBOLS.map((symbol) => (
          <PriceRow key={symbol} symbol={symbol} quote={feed.quotes[symbol]} selected={selected === symbol} onSelect={onSelect} />
        ))}
      </div>
    </section>
  );
}
