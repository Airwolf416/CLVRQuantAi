import { useId, useState } from "react";

const CRYPTO = new Set(["BTC","ETH","SOL","WIF","DOGE","AVAX","LINK","ARB","PEPE","XRP","BNB","ADA","DOT","POL","UNI","AAVE","NEAR","SUI","APT","OP","TIA","SEI","JUP","ONDO","RENDER","INJ","FET","TAO","PENDLE","HBAR","TRUMP","HYPE"]);

// Only bare crypto tickers get the /USDT suffix; equities, FX etc. stay as sent.
export const ideaName = (asset) => (CRYPTO.has(asset) ? `${asset}/USDT` : asset);

export function Conviction({ value, label, color, note, testId }) {
  const radius = 26;
  const length = 2 * Math.PI * radius;
  const pct = typeof value === "number" ? Math.max(0, Math.min(100, value)) : null;
  const text = pct == null ? "—" : `${value.toFixed(1)}%`;
  return (
    <div className="ti-conviction">
      <div>
        <div className="ti-caps">{label}</div>
        <div className="ti-conviction-value" data-testid={testId}>{text}</div>
        {note && <div style={{ fontSize: 11, color: "var(--ti-muted)" }}>{note}</div>}
      </div>
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r={radius} fill="none" stroke="rgba(138,149,173,.16)" strokeWidth="6" />
        {pct > 0 && (
          <circle className="ti-ring-arc" cx="32" cy="32" r={radius} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round"
            strokeDasharray={length} strokeDashoffset={length * (1 - pct / 100)} transform="rotate(-90 32 32)" style={{ "--ti-ring-length": length }} />
        )}
        <text x="32" y="36" textAnchor="middle" fill="#fff" fontSize="11.5" fontWeight="600" fontFamily="IBM Plex Mono, monospace">{text}</text>
      </svg>
    </div>
  );
}

export function WhyDetails({ children }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="ti-why-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <span>Why?</span><span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      <div id={id} className={`ti-why${open ? " ti-why--open" : ""}`}>
        <div><div className="ti-why-body">{children}</div></div>
      </div>
    </>
  );
}

const percent = (n) => (typeof n === "number" && Number.isFinite(n) ? `${n.toFixed(1)}%` : "—");

// Every number comes from this card's own response; the combined haircut is
// derived from its calibrated and post-haircut scores.
export function ConvictionChain({ raw, calibrated, postHaircut, minimum, factors = [], shown }) {
  const multiplier = calibrated > 0 && typeof postHaircut === "number" ? postHaircut / calibrated : null;
  const haircuts = factors.filter((f) => !f.startsWith("Calibration policy"));
  const rows = [
    ["Raw model score", percent(raw)],
    ["Calibrated", percent(calibrated)],
    ["Haircut", multiplier == null ? "—" : multiplier > 0.999 ? "none" : `× ${multiplier.toFixed(3).replace(/0$/, "")}`],
    ["Post-haircut", percent(postHaircut)],
    ...(typeof shown === "number" && typeof postHaircut === "number" && Math.abs(shown - postHaircut) >= 0.5 ? [["Shown after cap", percent(shown)]] : []),
    ["Minimum required", percent(minimum)],
  ];
  return (
    <div style={{ marginBottom: 8 }} data-testid="conviction-chain">
      {rows.map(([name, value]) => <div key={name} className="ti-chain-row"><span>{name}</span><span>{value}</span></div>)}
      {multiplier != null && multiplier <= 0.999 && haircuts.length > 0 && <div>Haircut from: {haircuts.join(" · ")}</div>}
      {typeof raw === "number" && typeof calibrated === "number" && raw !== calibrated && <div>Calibration replaces this raw score with a fixed ceiling, so different raw scores can end up identical.</div>}
      <div>This policy-adjusted score is not a measured win probability.</div>
    </div>
  );
}
