import { useEffect, useRef, useState } from "react";
import { LIVE_SYMBOLS } from "./useLiveQuotes.js";
import { useTick } from "./LivePrices.jsx";
import CandlePlot, { price, useWidth } from "./CandlePlot.jsx";
import { HOUR, instrumentFor, useCandles, useInView } from "./candles.js";

const POLL_MS = 6000;
const STALE_MS = 2 * POLL_MS;
const LEAVE_MS = 150;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export default function LiveChart({ symbol, quote }) {
  const [shown, setShown] = useState(symbol);
  const [leaving, setLeaving] = useState(false);
  const [now, setNow] = useState(Date.now());
  const section = useRef(null);
  const [body, width] = useWidth();
  const inView = useInView(section);
  const [height, setHeight] = useState(210);

  // Load the other symbols once so switching can animate straight away.
  const loaded = LIVE_SYMBOLS.map((coin) => useCandles(instrumentFor(coin), null));
  const { entry, retry } = useCandles(instrumentFor(shown), inView ? POLL_MS : null);

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    const measure = () => setHeight(body.current?.clientHeight || 210);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [width]);

  useEffect(() => {
    if (symbol === shown) { setLeaving(false); return undefined; }
    if (reducedMotion()) { setShown(symbol); return undefined; }
    setLeaving(true);
    const swap = setTimeout(() => { setShown(symbol); setLeaving(false); }, LEAVE_MS);
    return () => clearTimeout(swap);
  }, [symbol, shown]);

  const live = shown === symbol ? quote : null;
  let all = entry?.candles || [];
  const current = all[all.length - 1];
  // Fold the live price into the forming candle so chart, OHLC and price rows agree.
  if (current && live && live.at >= entry.at && now - current.t < HOUR) {
    all = [...all.slice(0, -1), { ...current, c: live.price, h: Math.max(current.h, live.price), l: Math.min(current.l, live.price) }];
  }
  const last = all[all.length - 1];
  const stale = Boolean(last) && (now - Math.max(entry.at, live?.at || 0) > STALE_MS || now - last.t > 2 * HOUR);
  const tick = useTick(last?.c, shown);

  return (
    <section ref={section} className={`ti-card ti-chart${leaving ? " ti-chart--leaving" : ""}`} aria-label={`${shown} chart`} data-testid="trade-ideas-chart">
      <div className="ti-chart-head">
        <div>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{shown}-PERP</div>
          <div style={{ fontSize: 10, color: stale ? "var(--ti-warn)" : "var(--ti-muted)" }}>
            <span className={`ti-dot${!last || stale ? " ti-dot--off" : ""}`} />
            {!last ? "1H" : stale ? "1H · STALE" : "1H · Live"} · Hyperliquid
          </div>
        </div>
        <div className="ti-ohlc">
          {["o", "h", "l", "c"].map((k) => <span key={k}>{k.toUpperCase()} {last ? price(last[k]) : "—"}</span>)}
        </div>
      </div>
      <div className="ti-chart-body" ref={body}>
        {last ? (
          <CandlePlot all={all} width={width} height={height} name={shown} plotKey={shown} stale={stale} tick={tick} />
        ) : (
          <div className="ti-chart-msg">
            {entry?.failed ? (
              <>
                <span>Chart data unavailable.</span>
                <button type="button" className="ti-chip" onClick={retry}>Retry</button>
              </>
            ) : <div className="ti-shimmer" role="status" aria-label={`Loading ${shown} chart`} />}
          </div>
        )}
      </div>
    </section>
  );
}
