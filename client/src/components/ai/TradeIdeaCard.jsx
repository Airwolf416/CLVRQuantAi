import { useState } from "react";
import { apiFetch } from "../../lib/apiClient";
import { symbolOf } from "./candles.js";
import { Conviction, ConvictionChain, WhyDetails, ideaName } from "./TradeIdeaParts.jsx";
import IdeaChart from "./IdeaChart.jsx";
import TapToExpand from "./TapToExpand.jsx";

const MONO = "'IBM Plex Mono', monospace";
const SANS = "'Barlow', system-ui, sans-serif";

function copyToClipboard(text) {
  try { navigator.clipboard.writeText(text); } catch { }
}

export default function TradeIdeaCard({ trade, rank, mode, isElite, locked, onAlertCreated, animateIn = false, dealDelay = 0, expanded = false, onToggle, linked = false }) {
  // Latched at mount so later price re-renders can't cut the entrance short.
  const [deal] = useState(animateIn);
  const [copied, setCopied] = useState(false);
  const [alertStatus, setAlertStatus] = useState(null);
  const isLong = trade.direction === "LONG";

  const entry = trade.entry;
  const tp1 = trade.tp1?.price || trade.tp1;
  const sl = trade.sl;
  const tp1Pct = entry && tp1 ? (((tp1 - entry) / entry) * 100).toFixed(1) : null;
  const slPct = entry && sl ? (((sl - entry) / entry) * 100).toFixed(1) : null;
  const rr = trade.tp1?.rr || (entry && tp1 && sl ? `${(Math.abs(tp1 - entry) / Math.abs(entry - sl)).toFixed(1)}:1` : "—");
  const rawConviction = typeof trade.conviction === "number" ? trade.conviction : null;
  // ConvictionCap (May 2026): if the server capped the displayed value,
  // show that — never the raw ≥50 number — and surface a REVIEW chip so
  // users know the historical record above this threshold is unreliable.
  const hasCap = typeof trade.displayedConviction === "number"
    && trade.displayedConviction < (rawConviction ?? 0);
  // 1-decimal headline: the post-haircut score, unless a server cap lowered it.
  const postHaircut = typeof trade.hardener?.postHaircutConvictionPct === "number" ? trade.hardener.postHaircutConvictionPct : null;
  const offListCapped = postHaircut != null && rawConviction != null && rawConviction < Math.round(postHaircut);
  const conviction = hasCap ? trade.displayedConviction
    : offListCapped || postHaircut == null ? rawConviction : postHaircut;
  const haircutNames = { chase: "Chase (late entry after a big 24h move)", crowded: "Crowding", "low-sample": "Low sample (under 30 resolved trades)" };
  const reviewFlag = !!trade.highConvictionReview;

  const fmtP = (p) => {
    if (!p && p !== 0) return "—";
    const n = Number(p);
    if (isNaN(n)) return "—";
    if (n >= 1000) return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 0 });
    if (n >= 1) return "$" + n.toFixed(2);
    return "$" + n.toFixed(6);
  };

  const handleCopy = () => {
    const txt = `${trade.asset} ${trade.direction} | Entry: ${fmtP(entry)} | TP1: ${fmtP(tp1)} | SL: ${fmtP(sl)} | R:R: ${rr}`;
    copyToClipboard(txt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSetAlert = async () => {
    if (alertStatus === "saving" || alertStatus === "done") return;
    if (!entry) return;
    setAlertStatus("saving");
    try {
      const sym = (trade.asset || "").replace(/\/USDT?$/i, "").replace(/\/USD$/i, "").trim();
      const res = await apiFetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          sym,
          field: "price",
          condition: isLong ? "<=": ">=",
          threshold: entry,
          label: `${trade.direction} ${sym} entry @ ${fmtP(entry)}`,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed");
      }
      setAlertStatus("done");
      if (onAlertCreated) onAlertCreated();
      setTimeout(() => setAlertStatus(null), 3000);
    } catch {
      setAlertStatus("error");
      setTimeout(() => setAlertStatus(null), 2500);
    }
  };

  const killClockSimple = (kc) => {
    if (!kc) return "";
    const h = parseInt(kc);
    if (h <= 4) return "Exit within a few hours";
    if (h <= 24) return "Exit by tonight if no move";
    if (h <= 72) return "Hold 1-3 days";
    return `Hold up to ${kc}`;
  };

  // Parse killClock → hours (for "Exit by" timestamp)
  const parseKillHours = (kc) => {
    if (!kc) return null;
    const s = String(kc).toUpperCase().trim();
    const minMatch = s.match(/(\d+)\s*MIN/);
    if (minMatch) return parseInt(minMatch[1], 10) / 60;
    const hMatch = s.match(/(\d+(?:\.\d+)?)\s*H/);
    if (hMatch) return parseFloat(hMatch[1]);
    if (s.includes("DAY")) return 24;
    if (s.includes("SWING")) return 72;
    if (s.includes("SCALP")) return 4;
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
  };
  const killHours = parseKillHours(trade.killClock);
  const exitByLabel = killHours
    ? new Date(Date.now() + killHours * 3600000).toLocaleString("en-US", {
        timeZone: "America/New_York",
        weekday: killHours >= 24 ? "short" : undefined,
        hour: "numeric", minute: "2-digit",
      }) + " ET"
    : null;
  const holdLabel = killHours
    ? killHours < 1 ? `${Math.round(killHours * 60)} min`
      : killHours <= 4 ? `${Math.round(killHours)}H`
      : killHours <= 12 ? "Today"
      : killHours <= 24 ? "Today/Overnight"
      : `${Math.round(killHours / 24)}D`
    : null;

  return (
    <div
      data-testid={`trade-idea-card-${rank}`}
      data-symbol={symbolOf(trade.asset)}
      className={`ti-card ti-idea ${trade.kronos ? "ti-idea--kronos" : "ti-idea--pass"}${deal ? " ti-deal" : ""}${linked ? " ti-idea--linked" : ""}`}
      style={{
        filter: locked ? "blur(6px)" : "none",
        userSelect: locked ? "none" : "auto",
        pointerEvents: locked ? "none" : "auto",
        position: "relative",
        "--ti-delay": `${deal ? dealDelay : 0}ms`,
      }}
    >
      {trade.kronos && (
        <div className="ti-caps" style={{ padding: "6px 14px", color: "var(--ti-gold)", background: "rgba(201,168,76,0.08)" }}>⚡ Kronos — high conviction</div>
      )}

      <TapToExpand expanded={expanded} onToggle={onToggle} disabled={locked} label={symbolOf(trade.asset)}>
      <IdeaChart asset={trade.asset} expanded={expanded} entry={entry} levels={[
        { kind: "entry", label: "Entry", value: Number(entry) },
        { kind: "target", label: "Target", value: Number(tp1) },
        { kind: "stop", label: "Stop", value: Number(sl) },
      ]} />
      <div className="ti-idea-pad">
        <div className="ti-idea-head">
          <div>
            <span className="ti-idea-name">{ideaName(trade.asset) || "—"}</span>
            <span className="ti-idea-dir">{trade.direction}</span>
            <div className="ti-caps" style={{ marginTop: 4 }}>
              #{rank}
              {mode === "pro" && trade.tradeType ? ` · ${trade.tradeType}` : ""}
              {mode === "pro" && trade.volRegime ? ` · Vol ${trade.volRegime}` : ""}
            </div>
          </div>
          <span className="ti-pill ti-pill--pass">PASSING</span>
        </div>
        <Conviction value={conviction} label="CONVICTION" color="var(--ti-up)" testId={`text-conviction-${trade.asset || "card"}`} />
        {reviewFlag && (
          <div data-testid={`chip-review-${trade.asset || "card"}`} className="ti-pill ti-pill--below" style={{ display: "inline-block", marginTop: 6 }}>REVIEW</div>
        )}
      </div>
      </TapToExpand>

      <div style={{ padding: "0 14px", borderTop: "1px solid rgba(201,168,76,0.08)" }}>
        <div style={{ display: "grid", gridTemplateColumns: mode === "pro" ? "1fr" : "1fr", gap: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
            <span style={{ fontSize: 10, color: "rgba(255,255,255,0.5)", fontFamily: MONO }}>Entry</span>
            <span style={{ fontSize: 12, fontWeight: 700, color: "#c9a84c", fontFamily: MONO }}>{fmtP(entry)}</span>
          </div>

          {mode === "simple" ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span style={{ fontSize: 10, color: "rgba(255,255,255,0.5)", fontFamily: MONO }}>Target</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#22c55e", fontFamily: MONO }}>
                  {fmtP(tp1)}{tp1Pct ? <span style={{ fontSize: 9, marginLeft: 6, color: "#22c55e88" }}>({tp1Pct > 0 ? "+" : ""}{tp1Pct}%)</span> : ""}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span style={{ fontSize: 10, color: "rgba(255,255,255,0.5)", fontFamily: MONO }}>Stop</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#ef4444", fontFamily: MONO }}>
                  {fmtP(sl)}{slPct ? <span style={{ fontSize: 9, marginLeft: 6, color: "#ef444488" }}>({slPct > 0 ? "+" : ""}{slPct}%)</span> : ""}
                </span>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>TP1 ({trade.tp1?.pct || 50}%)</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#22c55e", fontFamily: MONO }}>{fmtP(tp1)} <span style={{ fontSize: 8, color: "#22c55e88" }}>{trade.tp1?.rr || ""}</span></span>
              </div>
              {trade.tp2 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                  <span style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>TP2 ({trade.tp2?.pct || 30}%)</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: "#22c55e", fontFamily: MONO }}>{fmtP(trade.tp2?.price || trade.tp2)} <span style={{ fontSize: 8, color: "#22c55e88" }}>{trade.tp2?.rr || ""}</span></span>
                </div>
              )}
              {trade.tp3 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                  <span style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>TP3 ({trade.tp3?.pct || 20}%) {trade.tp3?.trailing ? "trail" : ""}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: "#22c55e", fontFamily: MONO }}>{fmtP(trade.tp3?.price || trade.tp3)}</span>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                <span style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>SL</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#ef4444", fontFamily: MONO }}>{fmtP(sl)}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* PROMINENT LEVERAGE + HOLD-TIME STRIP — visible in BOTH simple & pro modes */}
      {(trade.leverage || holdLabel) && (
        <div data-testid={`leverage-hold-strip-${rank}`} style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 0,
          padding: "10px 14px",
          margin: "0 14px 8px",
          background: "rgba(0,0,0,0.3)",
          border: "1px solid rgba(201,168,76,0.12)",
          borderRadius: 8,
        }}>
          <div style={{ borderRight: "1px solid rgba(255,255,255,0.06)", paddingRight: 10 }}>
            <div style={{ fontSize: 8, color: "rgba(255,255,255,0.45)", fontFamily: MONO, letterSpacing: "0.1em", marginBottom: 3 }}>⚡ LEVERAGE</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: "#c9a84c", fontFamily: MONO, lineHeight: 1 }}>
              {trade.leverage || "—"}{trade.leverage && !String(trade.leverage).includes("MAX") ? <span style={{ fontSize: 9, fontWeight: 400, color: "rgba(201,168,76,0.6)", marginLeft: 4 }}>MAX</span> : null}
            </div>
          </div>
          <div style={{ paddingLeft: 12 }}>
            <div style={{ fontSize: 8, color: "rgba(255,255,255,0.45)", fontFamily: MONO, letterSpacing: "0.1em", marginBottom: 3 }}>⏱ HOLD TIME</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: "#e0e0e0", fontFamily: MONO, lineHeight: 1 }}>{holdLabel || "—"}</div>
            {exitByLabel && (
              <div style={{ fontSize: 8, color: "#00d4ff", fontFamily: MONO, marginTop: 4, letterSpacing: "0.04em" }}>
                Exit by: {exitByLabel}
              </div>
            )}
          </div>
        </div>
      )}

      <div style={{ padding: "10px 14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <span style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>R:R</span>
          <span style={{ fontSize: 11, fontWeight: 800, color: "#e0e0e0", fontFamily: MONO }}>{rr}</span>
        </div>
        {mode === "pro" && (
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            {trade.edge && <span style={{ fontSize: 8, color: "#00d4ff", fontFamily: MONO }}>Edge: {trade.edge} ({trade.edgeSource || "est"})</span>}
            {trade.leverage && <span style={{ fontSize: 8, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>Lev: {trade.leverage}</span>}
            {trade.killClock && <span style={{ fontSize: 8, color: "rgba(255,255,255,0.4)", fontFamily: MONO }}>Kill: {trade.killClock}</span>}
          </div>
        )}

        {mode === "pro" && trade.scores && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4, marginTop: 10 }}>
            {Object.entries(trade.scores).map(([k, v]) => (
              <div key={k} style={{ textAlign: "center" }}>
                <div style={{ fontSize: 7, color: "rgba(255,255,255,0.3)", fontFamily: MONO, letterSpacing: "0.06em", marginBottom: 2 }}>{k.substring(0, 4).toUpperCase()}</div>
                <div style={{ height: 3, background: "rgba(255,255,255,0.05)", borderRadius: 2, overflow: "hidden" }}>
                  <div style={{ width: `${v}%`, height: "100%", background: v >= 65 ? "#22c55e" : v >= 40 ? "#f59e0b" : "#ef4444", borderRadius: 2 }} />
                </div>
                <div style={{ fontSize: 8, color: "rgba(255,255,255,0.5)", fontFamily: MONO, marginTop: 1 }}>{v}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ padding: "0 14px 12px" }}>
        <div style={{ fontSize: 11, color: "#e0e0e0", fontFamily: SANS, lineHeight: 1.7 }}>{trade.thesis}</div>

        {mode === "simple" && trade.killClock && (
          <div style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", fontFamily: SANS, marginTop: 6 }}>
            ⏱ {killClockSimple(trade.killClock)}
          </div>
        )}

        {mode === "pro" && trade.invalidation && (
          <div style={{ fontSize: 9, color: "#ef4444", fontFamily: SANS, marginTop: 6 }}>
            ✖ {trade.invalidation}
          </div>
        )}
        {mode === "pro" && trade.postTp1 && (
          <div style={{ fontSize: 9, color: "#22c55e", fontFamily: SANS, marginTop: 4 }}>
            ✓ Post-TP1: {trade.postTp1}
          </div>
        )}

      </div>

      <WhyDetails>
          <ConvictionChain
            raw={trade.edgePolicy?.rawConvictionPct}
            calibrated={trade.edgePolicy?.recalibratedConvictionPct}
            postHaircut={postHaircut}
            minimum={trade.hardener?.convictionFloorPct}
            factors={(trade.flags || []).map((f) => haircutNames[f]).filter(Boolean)}
            shown={conviction}
          />
          {reviewFlag && <p style={{ margin: "0 0 8px" }}>Raw model confidence was ≥50; the displayed value is capped at 49 while the confidence model is being recalibrated.</p>}
          {mode === "pro" && trade.flags?.length > 0 && <ul>{trade.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>}
      </WhyDetails>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0, borderTop: "1px solid rgba(201,168,76,0.08)" }}>
        <button
          data-testid={`btn-copy-trade-${rank}`}
          onClick={handleCopy}
          className="motion-press"
          style={{ padding: "10px 8px", background: "transparent", border: "none", borderRight: "1px solid rgba(201,168,76,0.08)", color: copied ? "#22c55e" : "rgba(255,255,255,0.4)", cursor: "pointer", fontFamily: MONO, fontSize: 9, fontWeight: 600 }}
        >
          {copied ? "✓ Copied!" : "📋 Copy Trade"}
        </button>
        <button
          data-testid={`btn-alert-trade-${rank}`}
          onClick={handleSetAlert}
          disabled={alertStatus === "saving" || alertStatus === "done"}
          className="motion-press"
          style={{
            padding: "10px 8px", background: "transparent", border: "none",
            color: alertStatus === "done" ? "#22c55e" : alertStatus === "error" ? "#ef4444" : alertStatus === "saving" ? "rgba(255,255,255,0.3)" : "#c9a84c",
            cursor: alertStatus === "saving" || alertStatus === "done" ? "default" : "pointer",
            fontFamily: MONO, fontSize: 9, fontWeight: 600,
          }}
        >
          {alertStatus === "saving" ? "⏳ Saving..." : alertStatus === "done" ? "✓ Alert Set!" : alertStatus === "error" ? "✖ Failed" : "⏰ Set Alert"}
        </button>
      </div>
    </div>
  );
}
