# Non-Bloomberg oil sources — verified replacement

## What changed

Official public EIA data is now the primary oil source. Bloomberg is optional:
its absence no longer blocks the available global balance or OPEC panels, and
does not create an irrelevant missing-Bloomberg alert.

No API key, paid data subscription or new package is needed for these sources.
Existing WTI prices, technical signals, entries, stops, targets and safety gates
were not replaced. No GitHub push or production deployment was performed.

## Verified source contracts

| Information | Primary source | Definition and cadence |
|---|---|---|
| World production and consumption | EIA Short-Term Energy Outlook, Table3a | Total petroleum and other liquid fuels; million barrels/day; monthly, same release and matched reporting month |
| OPEC production | EIA STEO Table3a, copr_opec | EIA estimate of OPEC crude only, not an OPEC-issued report, OPEC+ or total liquids; monthly |
| U.S. commercial crude stocks | EIA WCESTUS1 | Excludes SPR; thousand barrels; weekly; not added to monthly world balance |
| Oil publications | EIA Today in Energy RSS | Attributed oil-related titles, publication dates, summaries and verified-format official article links; not a comprehensive newswire or validated sentiment score |

Sources:

- https://www.eia.gov/outlooks/steo/data.php
- https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx
- https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=WCESTUS1&f=W
- https://www.eia.gov/rss/todayinenergy.xml
- Reuse policy: https://www.eia.gov/about/copyrights_reuse.php

EIA permits reuse of its own data with acknowledgment and publication date.
Its logo, photographs and any third-party protected materials are not copied.

## Live verification on November 26, 2026

Release date: November10,2026. Accepted monthly history:58 observations,
January2022–October2026. Source-flagged forecast months excluded:14.
Past observations are labelled **EIA historical estimates, subject to revision**,
not final actuals, live flows or point-in-time historical vintages.

| Month | World production mb/d | World consumption mb/d | Supply minus demand mb/d |
|---|---|---|---|
| 2026-08 | 100.77145474 | 103.36241836 | −2.59096362 |
| 2026-09 | 103.08055767 | 104.05390035 | −0.97334268 |
| 2026-10 | 104.46989761 | 102.77963375 | +1.69026386 |

October balance change: +2.66360654 mb/d. Acceleration:
+1.04598560 mb/d. The existing transparent research rule classifies this
as accelerating loosening, not a forecast or calibrated trade probability.

EIA OPEC crude estimate: October23.205 mb/d versus September21.890 mb/d,
change+1.315 mb/d. This production is already included in the world total;
it is not added again as independent supply.

Weekly crude stocks remain418,906 thousand barrels at November20,
weekly change+1,109 thousand barrels.

Final authenticated request returned all three data groups available and
nine oil-publication articles with usable official links. One source article
with an empty article ID was rejected rather than displaying a broken link.
The original Alpha Desk overview still returned11 assets.

## Safeguards and caching

- Verify the publisher, workbook title, Table3a definitions, series identifiers,
  OPEC parent group, units, page/workbook release match and historical flags.
- Read stored numeric values only; do not execute formulas, macros or links.
  Bound download/ZIP/XML sizes and verify ZIP entry integrity.
- Exclude current/future months and every source-flagged forecast, even when
  its calendar month has already passed.
- Preserve an OPEC-only gap without discarding available global observations.
- Cache monthly sources24h and news6h; defer failed refreshes15min; retain
  last-good releases as explicitly stale. Check reporting age independently
  of retrieval time. Reuse monthly calculations while the verified release
  signature is unchanged.
- Reject invalid publication dates, untrusted article hosts and broken empty
  article IDs; deduplicate canonical article identities.
- Keep raw news separate from sentiment and economic-impact classifications.

## Application integration

- Server source readers: server/alphaDesk/eiaSteo.ts, eiaOilNews.ts,
  xlsxSourceReader.ts.
- Calculation/source orchestration: server/alphaDesk/oilIntelligence.ts and
  oilRules.ts.
- Dashboard: existing Alpha Desk oil section; real global and OPEC history,
  release dates, estimate caveats and public oil-publication details.
- Shared AI evidence now contains the EIA release, global condition/momentum,
  OPEC context and attributed oil publications. The oil-explanation prompt
  explicitly treats Bloomberg as optional and preserves source distinctions.

## Verification and remaining limits

- TypeScript passed.
- Full oil/Alpha Desk/shared-context suite:42 tests passed.
- Production build passed, with existing large-bundle/Browserslist warnings.
- A final article-link guard was confirmed with targeted parser tests and
  an authenticated live request after restart.
- Workflow restarted and served authenticated source requests successfully.
- Public mobile entry rendered without application console errors.
- The updated signed-in charts were not browser-retested; their response
  fields, calculations and bundled components were checked, not their entire
  interactive private UI journey.

The broader universal trading-engine work is not declared complete. Validated
per-asset news sentiment, full venue calendars, immutable historical vintages
and live composite-score calibration still require separate work. Headlines
are not silently converted into sentiment. The new unified research
recommendation remains WAIT / MONITOR; existing trading engines remain
authoritative.
