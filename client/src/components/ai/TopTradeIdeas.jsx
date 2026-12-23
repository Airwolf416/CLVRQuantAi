import { useState, useEffect, useCallback, useRef } from "react";
import TradeIdeaCard from "./TradeIdeaCard.jsx";
import TradeIdeasThinking from "./TradeIdeasThinking.jsx";
import MacroPreFlight from "./MacroPreFlight.jsx";
import LivePrices from "./LivePrices.jsx";
import LiveChart from "./LiveChart.jsx";
import useLiveQuotes from "./useLiveQuotes.js";
import { Conviction, ConvictionChain, WhyDetails, ideaName } from "./TradeIdeaParts.jsx";
import IdeaChart from "./IdeaChart.jsx";
import TapToExpand from "./TapToExpand.jsx";
import useConciergeClearance from "./useConciergeClearance.js";
import { symbolOf } from "./candles.js";
import "./tradeIdeas.css";
import { buildMarketSnapshot, buildMacroPreflightContext } from "../../utils/marketDataSnapshot.js";
import { apiFetch } from "../../lib/apiClient";
import { parseEvaluatedTradeIdeas } from "../../../../shared/tradeIdeasResponse.js";
import { useNewItemMotion, useStableResponseItemIds } from "../../hooks/useNewItemMotion.js";

const DEAL_STEP_MS = 100;

// Granular Today sub-timeframes — Quick / Hours / Full Day
const TODAY_MODES = {
  quick:   { label: "⚡ Quick",     subtitle: "5-30 min scalps", atrRef: "ATR(5m)", tp1Mult: 0.3, tp2Mult: 0.6, slMult: 0.20, killClock: "30 min", maxLev: { crypto: 10, equity: 5, commodity: 5, fx: 20 }, hold: "5-30 minutes", killHours: 0.5, style: "AGGRESSIVE — maximize gain on quick momentum bursts" },
  hours:   { label: "📊 Hours",     subtitle: "1-4 hour holds",  atrRef: "ATR(1H)", tp1Mult: 0.5, tp2Mult: 1.0, slMult: 0.35, killClock: "4H",     maxLev: { crypto: 7,  equity: 3, commodity: 5, fx: 15 }, hold: "1-4 hours",    killHours: 4,   style: "BALANCED — standard intraday parameters" },
  fullDay: { label: "☀️ Full Day",  subtitle: "4-12 hour holds", atrRef: "ATR(4H)", tp1Mult: 0.5, tp2Mult: 1.0, slMult: 0.50, killClock: "12H",    maxLev: { crypto: 5,  equity: 2, commodity: 3, fx: 10 }, hold: "4-12 hours",   killHours: 12,  style: "PATIENT — ride the full session move" },
};

// Research only: the server sends no entry, target or stop, so none are drawn.
function BelowGateCard({ record, index, dealDelay, expanded, onToggle, linked }) {
  return (
    <section
      data-testid={`card-below-gate-${index}`}
      data-symbol={symbolOf(record.asset)}
      aria-label={`${record.asset || "Research"} below gate`}
      className={`ti-card ti-idea ti-idea--below ti-deal${linked ? " ti-idea--linked" : ""}`}
      style={{ "--ti-delay": `${dealDelay}ms` }}
    >
      <TapToExpand expanded={expanded} onToggle={onToggle} label={symbolOf(record.asset)}>
        <IdeaChart asset={record.asset} expanded={expanded} />
        <div className="ti-idea-pad">
          <div className="ti-idea-head">
            <div>
              <div>
                <span className="ti-idea-name">{ideaName(record.asset) || "Unknown asset"}</span>
                {record.direction && <span className="ti-idea-dir">{record.direction}</span>}
              </div>
              <div className="ti-substatus">BELOW GATE · RESEARCH ONLY</div>
            </div>
            <span className="ti-pill ti-pill--below">NOT APPROVED</span>
          </div>
          <Conviction
            value={record.postHaircutConvictionPct}
            label="POST-HAIRCUT CONVICTION"
            color="var(--ti-warn)"
            note={`Minimum required: ${typeof record.minimumConvictionPct === "number" ? `${record.minimumConvictionPct.toFixed(1)}%` : "—"}`}
          />
        </div>
      </TapToExpand>
      <WhyDetails>
        <ConvictionChain
          raw={record.convictionTrace?.rawPct}
          calibrated={record.convictionTrace?.calibratedPct}
          postHaircut={record.postHaircutConvictionPct}
          minimum={record.minimumConvictionPct}
          factors={record.convictionTrace?.factors}
        />
        <div className="ti-caps">Veto reasons</div>
        {Array.isArray(record.reasons) && record.reasons.length > 0 ? (
          <ul>{record.reasons.map((reason, reasonIndex) => <li key={`${reasonIndex}-${reason}`}>{reason}</li>)}</ul>
        ) : (
          <div>No veto reasons supplied.</div>
        )}
      </WhyDetails>
    </section>
  );
}

export default function TopTradeIdeas({
  mode, isElite, isPro, isPreview,
  storePerps, storeSpot, cryptoPrices, equityPrices, metalPrices, forexPrices,
  liveSignals, newsFeed, macroEvents, insiderData, regimeData,
  storeMode, storeTotalMarkets, storeAlerts,
  onAlertCreated,
}) {
  const [loading, setLoading] = useState(false);
  const [trades, setTrades] = useState(null);
  const [error, setError] = useState(null);
  const [timeframe, setTimeframe] = useState("today");
  const [todayMode, setTodayMode] = useState("hours"); // quick | hours | fullDay
  const [marketTypeFilter, setMarketTypeFilter] = useState("BOTH");
  // Asset-class scope: ALL | CRYPTO | EQUITY | COMMODITY | FOREX. Picked
  // BEFORE the market-type (PERP/SPOT/BOTH) toggle so the user can first
  // narrow "I only care about FX today" then choose spot/perp within that.
  // Forex has no perp market on HL — when FOREX is selected we auto-flip
  // marketTypeFilter to SPOT (handled in the onClick below).
  const [assetClass, setAssetClass] = useState("ALL");
  const [preflight, setPreflight] = useState(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [chartSymbol, setChartSymbol] = useState("BTC");
  const liveFeed = useLiveQuotes();
  const [expandedCard, setExpandedCard] = useState(null);
  const [linkedSymbol, setLinkedSymbol] = useState(null);
  const root = useRef(null);
  const linkScroll = useRef(null);
  useConciergeClearance(root);
  useEffect(() => () => clearTimeout(linkScroll.current), []);

  const toggleCard = (id) => setExpandedCard((open) => (open === id ? null : id));
  const selectSymbol = (symbol) => {
    setChartSymbol(symbol);
    setLinkedSymbol(symbol);
    clearTimeout(linkScroll.current);
    // Let the main chart animate first, then bring a matching idea into view.
    linkScroll.current = setTimeout(() => {
      root.current?.querySelector(`.ti-idea[data-symbol="${symbol}"]`)?.scrollIntoView({ block: "nearest", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }, 700);
  };

  const tradeCount = isElite ? 6 : isPro ? 4 : 2;
  const maxTokens = isElite ? 6144 : 4096;
  const freeLimit = 2;

  const fetchPreflight = useCallback(async () => {
    setPreflightLoading(true);
    try {
      const res = await apiFetch("/api/macro/preflight", { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setPreflight(data);
        setPreflightLoading(false);
        return data;
      }
    } catch {}
    setPreflightLoading(false);
    return null;
  }, []);

  useEffect(() => { fetchPreflight(); }, [fetchPreflight]);

  const runTradeIdeas = async (forceFresh = false) => {
    if (loading) return;
    setLoading(true);
    setError(null);
    setTrades(null);
    setExpandedCard(null);

    try {
      const freshPreflight = await fetchPreflight();

      // Pass marketTypeFilter so the snapshot drops the wrong-section data
      // (PERP → no spot prices, SPOT → no perp prices). This fixes the bug
      // where selecting PERP returned an AMD entry priced at the Yahoo
      // spot ($145) even though AMD has a real HL perp on the xyz dex
      // ($340.50). Old code injected both Section A (HL xyz:AMD perp) AND
      // Section C (Yahoo AMD spot); AI grabbed the cheaper spot and labeled
      // it PERP. New code: under PERP, only Section A is shown, so the AI
      // can only quote the real perp price. signalFilter:true drops assets
      // without pump/dump movement so the AI focuses on real movers.
      const snap = buildMarketSnapshot({
        storePerps, storeSpot, cryptoPrices, equityPrices, metalPrices, forexPrices,
        liveSignals, newsFeed, macroEvents, insiderData, regimeData,
        storeMode, storeTotalMarkets, storeAlerts,
        marketTypeFilter,
        signalFilter: true,
        assetClass,
      });

      const macroCtx = buildMacroPreflightContext(freshPreflight);

      const tm = timeframe === "today" ? TODAY_MODES[todayMode] : null;
      const tfLabel = timeframe === "midterm" ? "MID-TERM (1-4 week)"
        : timeframe === "longterm" ? "LONG-TERM (1-3 month)"
        : `TODAY ${tm.label} (${tm.subtitle})`;

      const todayModeRule = tm ? `
TIMEFRAME MODE: ${tm.label} — ${tm.subtitle}
- ATR reference: ${tm.atrRef}
- TP1 = ${tm.tp1Mult}× ATR (50% position), TP2 = ${tm.tp2Mult}× ATR (30%), trail remainder
- SL    = ${tm.slMult}× ATR
- Kill clock: ${tm.killClock}
- Max hold: ${tm.hold}
- Style: ${tm.style}
- Max leverage caps: crypto ${tm.maxLev.crypto}x, equity ${tm.maxLev.equity}x, commodity ${tm.maxLev.commodity}x, fx ${tm.maxLev.fx}x

CRITICAL: Scale TPs to this timeframe. A 5-minute scalp with a 5% TP will NEVER hit. Keep TPs TIGHT and REALISTIC for the hold duration.
- ${todayMode === "quick"   ? 'Quick mode: typical crypto TP1 = 0.3-0.8%, TP2 = 0.6-1.5%. SL ~0.4-0.6%.'
   : todayMode === "hours"  ? 'Hours mode: typical crypto TP1 = 0.5-2%, TP2 = 1-3%. SL ~0.7-1.5%.'
                            : 'Full Day mode: typical crypto TP1 = 1-4%, TP2 = 2-6%. SL ~1.2-2.5%.'}
- Set "killClock":"${tm.killClock}" on every trade
- Respect the leverage caps above` : "";

      // ── Kronos forecast context (Elite) — pulled from in-memory cache populated by KronosPanel ──
      let kronosCtx = "";
      try {
        const cache = (typeof window !== "undefined" ? window.__clvrKronosCache : null) || {};
        const FRESH_MS = 60 * 60 * 1000; // 1 hour
        const now = Date.now();
        const rows = Object.entries(cache)
          .filter(([, v]) => v && (now - (v.ts || 0)) < FRESH_MS && v.ensemble_signal)
          .slice(0, 6)
          .map(([asset, v]) => {
            const ts = v.trajectories_summary || {};
            const traj = [ts.bear, ts.base, ts.bull].filter(x => typeof x === "number");
            const trajStr = traj.length === 3 ? ` · 5-candle trajectories (bear/base/bull): ${ts.bear.toFixed(2)} / ${ts.base.toFixed(2)} / ${ts.bull.toFixed(2)}` : "";
            const volStr = v.volatility_regime ? ` · vol ${v.volatility_regime}` : "";
            return `  ${asset} [${v.timeframe || "4h"}]: ${v.ensemble_signal}${volStr}${trajStr}`;
          });
        if (rows.length) {
          kronosCtx = `\n\nKRONOS FORECAST ENGINE SIGNALS (multi-trajectory K-line forecasts, AAAI 2026 inspired):\n${rows.join("\n")}\n→ For any asset listed above, you MUST align direction with the Kronos ensemble_signal:\n   STRONG_LONG / LONG → prefer LONG trades; STRONG_SHORT / SHORT → prefer SHORT trades; NEUTRAL → skip unless other evidence is overwhelming.\n→ If conviction + Kronos STRONG_LONG/STRONG_SHORT + OI confluence all agree, you MAY set kronos:true (Elite only, max 2 per batch).`;
        }
      } catch { /* ignore */ }

      // Server-side system prompt (feature:"tradeIdeas") holds all STATIC
      // instructions. The client sends ONLY dynamic data via `context`:
      // the selected market-type filter, timeframe focus, Kronos eligibility,
      // the mode-specific timeframe block, macro pre-flight rows, Kronos
      // forecast signals, the date/time, and the live market-data sections.
      const context = `TRADE COUNT: up to ${tradeCount} trade ideas
MARKET TYPE FILTER: ${marketTypeFilter}
TIMEFRAME FOCUS: ${tfLabel}
KRONOS ELIGIBILITY: ${isElite ? "enabled (Elite)" : "disabled"}
${todayModeRule ? todayModeRule + "\n" : ""}
MANDATORY STEP 1 — MACRO PRE-FLIGHT CHECK:
${macroCtx || "No macro data available. Proceed with CAUTION flag."}${kronosCtx}

TODAY: ${new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })} | ET: ${snap.nowET}

${snap.sections}`;

      const userMsg = `Generate ${tfLabel} TOP ${tradeCount} TRADE IDEAS. Return ONLY valid JSON matching the structure. No markdown, no text. Use live prices.`;

      // Focus tickers — server uses these to attach per-ticker Statistical
      // Brain blocks (LONG+SHORT empirical edge from resolved-trade history)
      // AND intraday execution context (VWAP / ORH / ORL) for eligible spot
      // tickers (equities / FX / commodities — crypto/perps are skipped by
      // the eligibility check). Capped at 10 server-side. attachBrainSummary
      // additionally pulls the global top-combos table so the AI sees which
      // (token, direction) combos are PREFERRED vs SUPPRESSED across the
      // entire 957-trade history.
      const focusTickers = [
        "BTC", "ETH", "SOL", "HYPE", "DOGE",
        "NVDA", "TSLA", "MSTR",
        "XAU", "CL",
      ];

      const res = await apiFetch("/api/ai/analyze", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feature: "tradeIdeas",
          context,
          userMessage: userMsg,
          maxTokens,
          attachBrainSummary: true,
          tickers: focusTickers,
          // Stable, user-agnostic cache descriptor so every Pro/Elite user with
          // the same filters shares one generated batch.
          ideaParams: {
            timeframe,                      // today | midterm | longterm
            horizon: todayMode,             // quick | hours | fullDay
            assetClass,                     // ALL | CRYPTO | EQUITY | COMMODITY | FOREX
            marketType: marketTypeFilter,   // PERP | SPOT | BOTH
            tradeCount,                     // 6 Elite / 4 Pro
          },
          // Elite-only: force a fresh re-roll, bypassing the shared cache.
          forceFresh,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setError("PRO_REQUIRED");
        } else if (data.error === "__MAINTENANCE__" || res.status === 503) {
          setError("MAINTENANCE");
        } else {
          setError(data.error || `Error ${res.status}`);
        }
        setLoading(false);
        return;
      }

      const text = data.text || "";
      try {
        {
          // Never extract a raw/fenced model payload into approved cards.
          // The server must validate and evaluate this exact envelope first.
          const parsed = parseEvaluatedTradeIdeas(text);
          setTrades(parsed);

          // ── Log trades to ai_signal_log for adaptive learning ──
          if (Array.isArray(parsed?.trades) && parsed.trades.length) {
            const loggableTrades = parsed.trades.filter(t => (
              !t?.researchOnly && t?.gateStatus !== "BELOW_GATE"
            ));
            const payload = loggableTrades.map(t => {
              const killClockHours = (() => {
                const k = String(t.killClock || "").toUpperCase();
                const m = k.match(/(\d+)\s*H/);
                if (m) return parseInt(m[1], 10);
                if (k.includes("DAY")) return 24;
                if (k.includes("SWING")) return 72;
                if (k.includes("SCALP")) return 4;
                return 24;
              })();
              const symbol = String(t.asset || "").split("/")[0].toUpperCase();
              return {
                token: symbol,
                direction: t.direction,
                tradeType: t.tradeType,
                entry: t.entry,
                tp1: t.tp1?.price ?? t.tp1,
                tp2: t.tp2?.price ?? t.tp2,
                tp3: t.tp3?.price ?? t.tp3,
                sl: t.sl,
                leverage: t.leverage,
                conviction: typeof t.conviction === "number" ? t.conviction : null,
                edge: t.edge,
                edgeSource: t.edgeSource,
                kronos: !!t.kronos,
                killClockHours,
                thesis: t.thesis,
                invalidation: t.invalidation,
                scores: t.scores,
              };
            });
            if (payload.length > 0) {
              apiFetch("/api/ai/log-trades", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ trades: payload }),
              }).catch(() => {});
            }
          }
        }
      } catch (parseErr) {
        setError("Failed to parse AI response. Please try again.");
      }
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  };

  const tradesList = trades?.trades || [];
  const belowGateList = Array.isArray(trades?.below_gate) ? trades.below_gate : [];
  const evaluationSummary = trades?.evaluation_summary;
  const evaluationCount = Number.isFinite(evaluationSummary?.evaluated)
    ? evaluationSummary.evaluated
    : Number.isFinite(trades?.empty_reason?.evaluated)
      ? trades.empty_reason.evaluated
      : null;
  const tradeItemIds = useStableResponseItemIds(tradesList, trade => trade?.id || trade?.signalId, "trade-idea");
  const isNewTrade = useNewItemMotion(tradeItemIds);

  return (
    <div ref={root} data-testid="section-trade-ideas" className="ti-root">
      <div className="ti-section-head">
        <div>
          <h3 style={{ margin: 0, fontSize: 22, fontFamily: "var(--ti-serif)", fontWeight: 700 }}>Trade Ideas</h3>
          <div className="ti-caps" style={{ fontSize: 11, marginTop: 2 }}>
            AI-generated · {tradeCount} signals · {timeframe === "today" ? "Intraday" : timeframe === "midterm" ? "Mid-term" : "Long-term"}
          </div>
        </div>
      </div>

      <MacroPreFlight data={preflight} loading={preflightLoading} />

      <LivePrices feed={liveFeed} selected={chartSymbol} onSelect={selectSymbol} />

      <LiveChart symbol={chartSymbol} quote={liveFeed.quotes[chartSymbol]} />

      {isPro && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="ti-filters">
            {[{ k: "today", l: "Today" }, { k: "midterm", l: "Mid-Term" }, { k: "longterm", l: "Long-Term" }].map(t => (
              <button className="motion-press" key={t.k} type="button" data-testid={`btn-tf-${t.k}`} aria-pressed={timeframe === t.k} onClick={() => setTimeframe(t.k)} >{t.l}</button>
            ))}
          </div>
          {timeframe === "today" && (
            <div className="ti-filters">
              <span className="ti-caps">Horizon</span>
              {Object.entries(TODAY_MODES).map(([key, m]) => (
                <button className="ti-chip motion-press" key={key} type="button" data-testid={`btn-todaymode-${key}`} aria-pressed={todayMode === key} onClick={() => setTodayMode(key)}>
                  {m.label}<small>{m.subtitle}</small>
                </button>
              ))}
            </div>
          )}
          <div className="ti-filters">
            <span className="ti-caps">Asset class</span>
            {[["ALL", "All"], ["CRYPTO", "Crypto"], ["EQUITY", "Equities"], ["COMMODITY", "Commodities"], ["FOREX", "Forex"]].map(([k, l]) => (
              <button className="ti-chip motion-press" key={k} type="button" data-testid={`btn-assetclass-${k.toLowerCase()}`} aria-pressed={assetClass === k} onClick={() => {
                setAssetClass(k);
                // FX has no perp market on HL — auto-flip to SPOT so the
                // user doesn't sit in a permanently-empty PERP+FOREX state.
                if (k === "FOREX" && marketTypeFilter === "PERP") setMarketTypeFilter("SPOT");
              }}>{l}</button>
            ))}
          </div>
          <div className="ti-filters">
            <span className="ti-caps">Market</span>
            {["PERP", "SPOT", "BOTH"].map(m => {
              // FX has no perp listings on HL — disable PERP under FOREX class.
              const disabled = assetClass === "FOREX" && m === "PERP";
              return (
                <button className="ti-chip motion-press" key={m} type="button" data-testid={`btn-market-${m}`} aria-pressed={marketTypeFilter === m} disabled={disabled}
                  title={disabled ? "Forex has no perp market — use SPOT or BOTH" : ""}
                  onClick={() => { if (!disabled) setMarketTypeFilter(m); }}>{m}</button>
              );
            })}
          </div>
        </div>
      )}

      <button type="button" data-testid="btn-generate-trades" className="ti-generate motion-press" onClick={() => runTradeIdeas(false)} disabled={loading}>
        {loading ? <><span className="ti-spinner" aria-hidden="true" />QuantBrain Analyzing...</> : `Generate Top ${tradeCount} Trade Ideas ✦`}
      </button>

      {isElite && trades && !loading && (
        <button type="button" data-testid="btn-reroll-trades" className="ti-reroll motion-press" onClick={() => runTradeIdeas(true)}>
          ↻ RE-ROLL FRESH (ELITE) — BYPASS SHARED CACHE
        </button>
      )}

      {error === "PRO_REQUIRED" && (
        <div className="ti-card ti-note">
          <div style={{ fontFamily: "var(--ti-serif)", color: "var(--ti-gold)", fontWeight: 700, marginBottom: 6 }}>✦ PRO FEATURE</div>
          AI Trade Ideas are exclusive to Pro subscribers.
        </div>
      )}

      {error === "MAINTENANCE" && (
        <div className="ti-card ti-note">🔧 AI engine is under maintenance. Please try again shortly.</div>
      )}

      {error && error !== "PRO_REQUIRED" && error !== "MAINTENANCE" && (
        <div role="alert" className="ti-card ti-note" style={{ borderColor: "rgba(255,92,108,.4)", color: "var(--ti-down)" }}>{error}</div>
      )}

      {!trades && !loading && !error && (
        <div className="ti-note">No ideas yet. Generate a batch to see evaluated setups.</div>
      )}

      {loading && <TradeIdeasThinking />}

      {evaluationSummary && (
        <div data-testid="text-trade-evaluation-counts" className="ti-summary">
          {evaluationSummary.passing} passing · {evaluationSummary.belowGate} below gate
        </div>
      )}

      {(tradesList.length > 0 || belowGateList.length > 0) && (
        <div className="motion-tab-content" key={`${timeframe}:${todayMode}:${assetClass}:${marketTypeFilter}`} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {tradesList.map((trade, i) => {
            const locked = !isPro && i >= freeLimit;
            const id = tradeItemIds[i];
            return (
              <div key={id} style={{ position: "relative" }}>
                <TradeIdeaCard trade={trade} rank={trade.rank || i + 1} mode={mode} isElite={isElite} locked={locked} onAlertCreated={onAlertCreated} animateIn={isNewTrade(id)} dealDelay={i * DEAL_STEP_MS}
                  expanded={expandedCard === id} onToggle={() => toggleCard(id)} linked={linkedSymbol === symbolOf(trade.asset)} />
                {locked && (
                  <div style={{
                    position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
                    background: "rgba(6,10,19,0.7)", borderRadius: 18, zIndex: 2,
                  }}>
                    <div style={{ textAlign: "center" }}>
                      <div style={{ fontSize: 20, marginBottom: 6 }}>🔒</div>
                      <div className="ti-caps" style={{ color: "var(--ti-gold)" }}>PRO</div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {belowGateList.map((record, index) => {
            const id = `below-gate-${record.asset || "research"}-${index}`;
            return (
              <BelowGateCard key={id} record={record} index={index} dealDelay={(tradesList.length + index) * DEAL_STEP_MS}
                expanded={expandedCard === id} onToggle={() => toggleCard(id)} linked={linkedSymbol === symbolOf(record.asset)} />
            );
          })}
        </div>
      )}

      {trades && tradesList.length === 0 && belowGateList.length === 0 && !loading && evaluationCount === 0 && (() => {
        // Reason-aware empty state driven by the server's structured
        // empty_reason. Falls back to a neutral message when absent.
        const er = trades.empty_reason || null;
        const type = er?.type;
        let icon = "⛔";
        let headline = "NO QUALIFYING SETUPS";
        let body = "No qualifying setups right now. Try a different horizon or asset class.";
        let chips = null;
        if (type === "CIRCUIT_BREAKER") {
          icon = "🛡️";
          headline = "SIGNAL ENGINE IN PROTECTIVE PAUSE";
          body = "Recent outcome quality triggered an automatic pause. The engine is rebuilding its sample and will resume automatically. This protects you from low-quality setups.";
        } else if (type === "MACRO_RISK_OFF") {
          icon = "🌊";
          headline = "MACRO RISK-OFF — LONGS PAUSED";
          body = er?.detail || "Broad risk-off conditions detected. Long setups are paused until the macro tape stabilizes.";
        } else if (type === "ALL_REJECTED") {
          icon = "🧪";
          headline = "NO SETUPS MET QUALITY GATES";
          body = `${er?.evaluated ?? 0} candidates were evaluated this run; none met the quality thresholds.`;
          chips = Array.isArray(er?.top_rejections) && er.top_rejections.length > 0 ? er.top_rejections : null;
        } else if (type === "NO_CANDIDATES") {
          icon = "🔎";
          headline = "NO CANDIDATES RETURNED THIS RUN";
          body = "The AI returned zero candidate trade plans for this request. No trade-idea quality gate rejected a candidate; this does not prove there were no market opportunities.";
        }
        const runTime = er?.generated_at && Number.isFinite(Date.parse(er.generated_at))
          ? new Date(er.generated_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
          : null;
        const perRunNote = type === "ALL_REJECTED" || type === "NO_CANDIDATES";
        const displayedChips = chips?.map(item => typeof item === "string"
          ? item
          : `${item.reason}${Number.isFinite(item.count) ? ` × ${item.count}` : ""}`);
        return (
          <div data-testid="card-empty-trade-ideas" className="ti-card ti-note">
            <div style={{ fontSize: 28, marginBottom: 8 }}>{icon}</div>
            <div data-testid="text-empty-headline" style={{ fontSize: 12, fontWeight: 700, color: "#ef4444", fontFamily: "var(--ti-mono)", marginBottom: 6 }}>{headline}</div>
            <div data-testid="text-empty-body" style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", fontFamily: "var(--ti-sans)" }}>{body}</div>
            {perRunNote && <div data-testid="text-empty-run-scope" style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", fontFamily: "var(--ti-mono)", marginTop: 7 }}>
              This request only{runTime ? ` · checked ${runTime}` : ""}
            </div>}
            {displayedChips && displayedChips.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 6, marginTop: 10 }}>
                {displayedChips.map((r, i) => (
                  <span key={i} data-testid={`chip-rejection-${i}`} style={{ fontSize: 11, fontFamily: "var(--ti-mono)", color: "rgba(255,255,255,0.55)", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 6, padding: "3px 8px" }}>{r}</span>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {trades && tradesList.length === 0 && belowGateList.length === 0 && !loading && evaluationCount !== 0 && (
        <div data-testid="card-evaluation-data-unavailable" role="alert" className="ti-card" style={{ padding: "14px 16px", borderColor: "rgba(255,92,108,.35)" }}>
          <div style={{ fontFamily: "var(--ti-mono)", fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", color: "#ef7777" }}>
            EVALUATION DATA UNAVAILABLE
          </div>
          <div style={{ marginTop: 6, fontFamily: "var(--ti-sans)", fontSize: 12, lineHeight: 1.55, color: "rgba(255,255,255,0.52)" }}>
            This response contains no passing cards or below-gate research records, so its evaluation result cannot be verified.
          </div>
          <button
            type="button"
            data-testid="btn-retry-evaluation-data"
            onClick={() => runTradeIdeas(false)}
            disabled={loading}
            style={{
              marginTop: 10, padding: "7px 10px", borderRadius: 5,
              border: "1px solid rgba(239,119,119,0.3)", background: "rgba(239,119,119,0.07)",
              color: "#ef9999", fontFamily: "var(--ti-mono)", fontSize: 8, fontWeight: 700,
              letterSpacing: "0.08em", cursor: loading ? "not-allowed" : "pointer",
            }}
          >RETRY EVALUATION</button>
        </div>
      )}
    </div>
  );
}
