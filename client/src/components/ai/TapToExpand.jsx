import { useEffect, useRef } from "react";

// The chart and card header are one tap target; the hint button carries the state.
export default function TapToExpand({ expanded, onToggle, disabled, label, children }) {
  const root = useRef(null);
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    const opened = expanded && !wasExpanded.current;
    wasExpanded.current = expanded;
    if (!opened) return undefined;
    // Wait for the chart to finish growing (and any other card to collapse).
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const scroll = setTimeout(() => root.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" }), still ? 0 : 380);
    return () => clearTimeout(scroll);
  }, [expanded]);

  return (
    <div ref={root} className="ti-tap" onClick={disabled ? undefined : onToggle}>
      {children}
      <button type="button" className="ti-tap-hint" aria-expanded={expanded} aria-label={`${expanded ? "Hide" : "Show"} ${label} chart details`} disabled={disabled}>
        <span>{expanded ? "Tap to collapse" : "Tap for chart"}</span><span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
      </button>
    </div>
  );
}
