import { useEffect, useRef, useState } from "react";
import CandlePlot, { price, useWidth, visibleCount } from "./CandlePlot.jsx";
import { useTick } from "./LivePrices.jsx";
import { HOUR, instrumentFor, symbolOf, useCandles, useInView } from "./candles.js";
import { useDexQuotes } from "./useLiveQuotes.js";
import { correlation } from "./chartMath.js";

export const MINI_HEIGHT = 130;
export const FULL_HEIGHT = 250;
const EXPANDED_POLL = 5000;
const MINI_POLL = 30_000;
// A chart this far from the idea's entry is a different instrument or unit.
const MAX_ENTRY_GAP = 0.15;

const signed = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;

export default function IdeaChart({ asset, expanded, levels = [], entry: entryPrice }) {
  const instrument = instrumentFor(asset);
  const symbol = symbolOf(asset) || "—";
  const root = useRef(null);
  const inView = useInView(root);
  const [body, width] = useWidth();
  const poll = expanded ? EXPANDED_POLL : MINI_POLL;
  const { entry, retry } = useCandles(instrument, inView ? poll : null);
  const market = useDexQuotes(instrument ? (instrument.coin.startsWith("xyz:") ? "xyz" : "") : null);
  const btcMarket = useDexQuotes(expanded ? "" : null);
  const compare = expanded && instrument && symbol !== "BTC";
  const btc = useCandles(compare ? instrumentFor("BTC") : null, null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);

  const quote = instrument ? market.quotes[instrument.coin] : undefined;
  const livePrice = quote ? quote.price * instrument.scale : null;
  let all = entry?.candles || [];
  const current = all[all.length - 1];
  // Fold the live price into the forming candle so header, tag and OHLC agree.
  if (current && livePrice && quote.at >= entry.at && now - current.t < HOUR) {
    all = [...all.slice(0, -1), { ...current, c: livePrice, h: Math.max(current.h, livePrice), l: Math.min(current.l, livePrice) }];
  }
  let last = all[all.length - 1];
  const anchor = Number(entryPrice);
  const mismatch = Boolean(last) && anchor > 0 && Math.abs(last.c / anchor - 1) > MAX_ENTRY_GAP;
  if (mismatch) { all = []; last = undefined; }
  // Stale after twice the expected refresh interval, or with no recent candle.
  const age = last ? Math.max(0, Math.round((now - entry.at) / 1000)) : null;
  const stale = Boolean(last) && (now - entry.at > 2 * poll || now - last.t > 2 * HOUR);
  const tick = useTick(last?.c, symbol);
  const shownLevels = expanded ? levels.filter((l) => Number.isFinite(l.value) && l.value > 0) : [];

  const chg = last ? quote?.chg ?? null : null;
  const btcChg = btcMarket.quotes.BTC?.chg ?? null;
  const corr = compare && last && btc.entry ? correlation(entry.candles, btc.entry.candles, now) : null;
  const visible = all.slice(-visibleCount(width));
  const low = Math.min(...visible.map((c) => c.l)), high = Math.max(...visible.map((c) => c.h));

  return (
    <div className="ti-idea-chart" ref={root} data-testid={`idea-chart-${symbol}`}>
      <div className="ti-idea-chart-head">
        <span className="ti-idea-chart-label"><span className={`ti-dot${!last || stale ? " ti-dot--off" : ""}`} />{symbol} · 1H{last && !stale ? " · Live" : ""}{instrument ? " · Perp" : ""}</span>
        {stale && <span className="ti-stale-badge">STALE</span>}
        <span className="ti-idea-quote">
          <span>{last ? price(last.c) : "—"}</span>
          <span className={chg == null ? "ti-dim" : chg >= 0 ? "ti-up" : "ti-down"}>{chg == null ? "—" : `${signed(chg)} ${chg >= 0 ? "▲" : "▼"}`}<small> 24h</small></span>
        </span>
      </div>
      {expanded && (
        <div className="ti-ohlc ti-idea-ohlc">
          {["o", "h", "l", "c"].map((k) => <span key={k}>{k.toUpperCase()} {last ? price(last[k]) : "—"}</span>)}
          <span style={{ color: "var(--ti-gold)" }}>━ MA20</span>
        </div>
      )}
      <div className="ti-idea-chart-body" ref={body} style={{ height: expanded ? FULL_HEIGHT : MINI_HEIGHT }}>
        {last ? (
          <CandlePlot all={all} width={width} height={expanded ? FULL_HEIGHT : MINI_HEIGHT} name={symbol} plotKey={expanded ? "full" : "mini"} stale={stale} tick={tick} levels={shownLevels} />
        ) : (
          <div className="ti-chart-msg">
            {!instrument ? <span>Chart unavailable for {symbol}.</span>
              : mismatch ? <span>Chart unavailable: market price doesn't match this idea.</span>
              : entry?.failed ? (
                <>
                  <span>Chart unavailable.</span>
                  <button type="button" className="ti-chip" onClick={(e) => { e.stopPropagation(); retry(); }}>Retry</button>
                </>
              ) : <div className="ti-shimmer" role="status" aria-label={`Loading ${symbol} chart`} />}
          </div>
        )}
      </div>
      {expanded && last && (
        <div className="ti-idea-chart-foot">
          {compare && (
            <div data-testid="chart-relative">
              vs BTC 24h: {chg != null && btcChg != null ? `${signed(chg - btcChg)} (${symbol} ${signed(chg)} · BTC ${signed(btcChg)})` : "—"}
              {corr != null && ` · corr vs BTC (7d, 1h): ${corr.toFixed(2)}`}
            </div>
          )}
          <div>Price range shown: {((high - low) / low * 100).toFixed(1)}%</div>
          <div data-testid="chart-provenance">
            Hyperliquid perp · 1H · Last candle {new Date(last.t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })} · Updated {age}s ago
          </div>
        </div>
      )}
    </div>
  );
}
