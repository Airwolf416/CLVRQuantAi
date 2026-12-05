/** Source-period IDs, not request time, define one dismissible observation. */
export function filterOilAlerts(candidates, seenIds, minimums) {
  const unique = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate?.id || seenIds.includes(String(candidate.id))) continue;
    const type = String(candidate.type || "").toLowerCase();
    const minimum = type.startsWith("inventory-") ? minimums.minimumInventoryChangeThousandBarrels
      : ["deficit-widening", "surplus-increasing", "momentum-accelerating"].includes(type) ? minimums.minimumBalanceChangeMbd
        : type === "opec-change" ? minimums.minimumOpecChangeMbd : null;
    if (minimum != null && (typeof candidate.magnitude !== "number"
      || !Number.isFinite(candidate.magnitude) || Math.abs(candidate.magnitude) < minimum)) continue;
    unique.set(String(candidate.id), candidate);
  }
  return [...unique.values()];
}
