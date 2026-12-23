---
name: xyz signal scope
description: User-approved separation of xyz scoring from the existing crypto feed and refresh constraints.
---
Keep the xyz daily SMA/RSI signals in a separate “Equities & more” table; do not change the existing crypto signal feed or treat this table as permission to enable xyz in other scanners.

**Why:** The requested daily scoring rules were not the existing crypto feed's rules. The user explicitly chose a separate scored xyz table instead of replacing the crypto view.

**How to apply:** Preserve the existing crypto fetching, scoring, and emission boundaries when extending xyz coverage.

Budget candle requests across all app replicas and existing Hyperliquid workers, and refresh daily history independently of mark prices.

**Why:** A complete xyz candle pass takes several minutes within the shared per-IP API budget; awaiting it on each history expiry freezes otherwise-live mark updates.

**How to apply:** Preserve responsive progress on cold starts, paced requests, explicit stale/error states, and independent metadata refreshes. Never classify failed requests as empty candle histories.
