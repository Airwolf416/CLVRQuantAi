const SANS = "'Barlow', system-ui, sans-serif";

const STATUS_COLORS = {
  CLEAR: { tone: "clear", icon: "✅", color: "#2fd48a", label: "MACRO CLEAR" },
  CAUTION: { tone: "caution", icon: "⚠️", color: "#ff8c00", label: "MACRO CAUTION" },
  BLOCKED: { tone: "blocked", icon: "🚫", color: "#ff4444", label: "MACRO BLOCKED" },
};

export default function MacroPreFlight({ data, loading }) {
  if (loading) {
    return <div className="ti-macro ti-macro--unknown">📡 Checking macro conditions...</div>;
  }

  if (!data) return <div className="ti-macro ti-macro--unknown">📡 Macro status unavailable</div>;

  const cfg = STATUS_COLORS[data.status] || STATUS_COLORS.CLEAR;
  const checkedTime = data.timestamp ? new Date(data.timestamp).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: "America/New_York", hour12: true }) + " ET" : "";

  return (
    <div data-testid="macro-preflight-bar" className={`ti-macro ti-macro--${cfg.tone}`}>
      <div className="ti-macro-head">
        <span className="ti-caps" style={{ color: cfg.color, fontSize: 11 }}>📡 {cfg.label}</span>
        <span style={{ fontSize: 11, color: "var(--ti-muted)" }}>Checked {checkedTime || "—"}</span>
      </div>

      {data.eventsNext2H?.filter(e => e.status === "UPCOMING").length > 0 && (
        <div style={{ marginBottom: 4 }}>
          {data.eventsNext2H.filter(e => e.status === "UPCOMING").map((e, i) => (
            <div key={i} style={{ fontSize: 11, color: "#ff4444", fontFamily: SANS, lineHeight: 1.6 }}>
              {cfg.icon} {e.impact === "HIGH" ? "🔴" : "🟡"} {e.event} at {e.time} — {e.impact} impact
            </div>
          ))}
        </div>
      )}

      {data.eventsNext4H?.filter(e => e.status === "UPCOMING").length > 0 && (
        <div style={{ marginBottom: 4 }}>
          {data.eventsNext4H.filter(e => e.status === "UPCOMING").map((e, i) => (
            <div key={i} style={{ fontSize: 11, color: "#ff8c00", fontFamily: SANS, lineHeight: 1.6 }}>
              ⚠️ {e.event} at {e.time} — {e.impact}
            </div>
          ))}
        </div>
      )}

      {data.eventsNext24H?.length > 0 && data.eventsNext2H?.filter(e => e.status === "UPCOMING").length === 0 && (
        <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", fontFamily: SANS, lineHeight: 1.6 }}>
          Next event: {data.eventsNext24H[0].event} at {data.eventsNext24H[0].time} {data.eventsNext24H[0].date}
        </div>
      )}

      {data.breakingNews?.length > 0 && data.breakingNews.map((n, i) => (
        <div key={i} style={{ fontSize: 11, color: "#ff4444", fontFamily: SANS, lineHeight: 1.6, marginTop: 2 }}>
          🔴 Breaking: {n.headline}{n.affectedAssets?.length > 0 ? ` → Affects: ${n.affectedAssets.join(", ")}` : ""}
        </div>
      ))}
    </div>
  );
}
