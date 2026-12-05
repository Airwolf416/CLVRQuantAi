# Verified oil intelligence: implementation and remaining requirements

> **Source-status update:** The owner subsequently approved non-Bloomberg
> alternatives. Official no-key EIA STEO supply/demand and OPEC estimates,
> plus attributed public oil publications, are now connected. See
> [the verified replacement report](non-bloomberg-oil-sources.md).
> Bloomberg/key-related blockers below describe the initial delivery,
> not the current primary-source requirement. Broader calibration and coverage
> limits still apply.

## Delivery status

This is an **additive, partial implementation**, not completion of the full
universal trading-engine specification. The existing trading engine, emitted
trade levels, Hyperliquid integration, subscriptions and billing have not been
replaced. The new section is inside **Alpha Desk → Oil supply, demand & momentum**.
It is protected by Alpha Desk's existing Elite authorization.

No GitHub push or Railway deployment has been performed for this change.

## Data verification

- No Bloomberg SDK, authorized oil feed or entitled Bloomberg News connection
  was found. All six requested Bloomberg tickers remain **Data Unavailable**.
  Their owner-supplied descriptions are explicitly unverified; no unit or
  frequency compatibility is asserted.
- Missing identifiers: `OMRSD001 Index`, `OMRSS001 Index`,
  `OPCRTOTL Index`, `DOESCRUD Index`, `ST14WO Index`, `ST14WC Index`.
  Definition, units, frequency, entitlement and history are unverified for
  every identifier; none was silently replaced by an assumed Bloomberg series.
- The existing Alpha Desk WTI feed is reused. No second WTI feed was added.
- The EIA public weekly inventory source was fetched successfully:
  https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=WCESTUS1&f=W
  The title and unit must match the expected series before data is accepted.
- An independent EIA current-inventory table corroborated the same observations:
  https://www.eia.gov/dnav/pet/pet_stoc_wstk_dcu_nus_w.htm
- Verified on November 25, 2026: November 6 = **414,417**, November 13 =
  **417,797**, November 20 = **418,906 thousand barrels**, commercial crude
  excluding lease stock / SPR. Latest weekly change = 418,906 − 417,797 =
  **+1,109 thousand barrels**. These are runtime observations, not defaults
  embedded in production code. The fetched historical series had 2,304
  observations.
- The public EIA monthly cross-check requires `EIA_API_KEY`, which is absent in
  development. It is not a replacement for Bloomberg. The code accepts only
  matching WORLD production/consumption observations for EIA product 53,
  “Total petroleum and other liquids”, with TBPD units; it converts by 1,000
  to mb/d, excludes current/future reporting months, and aligns reporting
  months. The configured live global series and its metadata still need
  end-to-end verification with an authorized key. No shared DEMO_KEY is used.
- Weekly inventory levels are never added to monthly global balances. Inventory
  observation dates are not claimed to be release dates. OPEC is not counted
  a second time as additional world supply.

## Baseline and preservation map

| Area | Existing paths retained |
|---|---|
| Market data and supported symbols | `server/services/marketData.ts`, `server/services/yahoo.ts`, `server/config/assets.ts` |
| WTI/asset technical calculations | `server/alphaDesk/calculations.ts`; existing levels unchanged, additive Wilder RSI field |
| Trading safety and geometry | `server/lib/emissionPolicy.ts`, `server/lib/geometryGuard.ts`, existing route hardening |
| Shared AI evidence | `server/lib/marketDecisionContext.ts`; bounded optional oil evidence added |
| Dashboard | `client/src/App.jsx`, existing tabs retained; additive Alpha Desk section |
| Source caches | Existing Redis helpers, with memory fallback and single-flight source fetches |
| Hyperliquid | Existing live workers, crypto and xyz tables, wallet/Monitor integrations retained |
| External alerts | Existing notification delivery unchanged; new oil notices are explicitly in-page only |

The existing source registry lists BTC, ETH, SOL, WIF, DOGE, AVAX, LINK, ARB, PEPE,
XRP, BNB, ADA, DOT, POL, UNI, AAVE, NEAR, SUI, APT, OP, TIA, SEI, JUP, ONDO,
RENDER, INJ, FET, TAO, PENDLE, HBAR, TRUMP and HYPE for its primary crypto pipeline.
The equity registry lists TSLA, NVDA, AAPL, GOOGL, META, MSFT, AMZN, MSTR, AMD,
PLTR, COIN, NFLX, HOOD, ORCL, TSM, GME, RIVN, BABA, HIMS and CRCL.
The broader FX registry includes EURUSD, GBPUSD, USDJPY, USDCHF, AUDUSD, USDCAD,
NZDUSD, EURGBP, EURJPY, GBPJPY, USDMXN, USDZAR, USDTRY and USDSGD.
Commodity mappings include gold, silver, WTI, Brent, natural gas, copper and
platinum, plus the existing basket-only commodity/proxy mappings.
These registries and their mappings were not edited.

The new research selector covers **133 registered/requested instrument symbols**.
Existing Alpha Desk histories and current CLVR/Hyperliquid quotes are reused;
registration does not imply complete observations or scoring authorization.
For example, the authenticated smoke check found LINK's normalized Hyperliquid
quote while US2Y correctly had no quote, source or score. EURCAD, USDBRL, US2Y
and every requested exchange/calendar were not independently confirmed as
working live feeds; their existence must not be inferred from the specification.

Before changes, the running public landing/dashboard entry rendered without
application errors. After restart, the live market worker reported 20/20
equities, 14/14 FX and 8/8 commodity refreshes. This does **not** prove every
instrument, private chart, trade flow or connected wallet works; full
instrument-by-instrument baseline replay remains unverified.

## Numbered closeout

Each BLOCKED entry describes the unfinished portion; any partial implementation
is listed explicitly rather than represented as completion.

1. **BLOCKED** — Architecture mapped and running public entry inspected; complete pre/post signed-in baseline replay for every asset/integration was not performed. Needs a comprehensive baseline test matrix and supported test access; see preservation map above.
2. **BLOCKED** — Existing registries, trading gates, charts, billing and Hyperliquid paths retained; existing Alpha Desk tests pass. Full item 2.10 regression acceptance across every requested instrument is not established, including feeds not found in the inspected registry.
3. **BLOCKED** — WTI reused and six unavailable series logged/displayed in `server/alphaDesk/oilIntelligence.ts`. Needs authorized Bloomberg access to independently verify ticker definitions, units, frequency, entitlement and historical retrieval.
4. **BLOCKED** — Compatible-period balance/trend calculator, signed surplus/deficit bars and conditional supply/demand chart implemented in `oilIntelligence.ts` / `OilMomentumChart.jsx`; no verified live global monthly feed. Needs Bloomberg access or a registered EIA key plus verification of the alternative series. Unavailable observations are never plotted as zero.
5. **BLOCKED** — Configurable historical-distribution momentum, acceleration, accelerating/decelerating tightening/loosening states, confirmed-reversal rules and bounded score implemented/tested in `oilIntelligence.ts`. `OilMomentumChart.jsx` provides a dedicated mixed bar/line view with zero line and no animation. Live monthly source history and visual verification with those actual observations remain blocked; no fixtures are injected into the dashboard.
6. **BLOCKED** — Requested Bloomberg DOESCRUD remains inaccessible. Separately labelled EIA inventory history, previous/current deltas, 4/13-week trends and momentum work in `oilIntelligence.ts` and `OilIntelligence.jsx`. Needs Bloomberg entitlement for the specifically requested source.
7. **BLOCKED** — OPCRTOTL unavailable; panel explicitly says Data Unavailable. Needs entitled historical OPEC production observations before its levels, trends and classifications can be verified.
8. **BLOCKED** — Conservative, transparent condition/change and WTI confirmation helpers implemented in `server/alphaDesk/oilRules.ts`; missing global/OPEC/growth inputs prevent the complete five-class fundamental engine. Requires those verified series and further configurable aggregation rules.
9. **DONE** — Additive fundamental confirmation and separate original WTI technical display in `oilRules.ts` / `OilIntelligence.jsx`; LONG+deficit+tightening and LONG+surplus+loosening conflict tests pass without mutating the technical object or emission engine.
10. **BLOCKED** — Synchronized 20/60/120-return matrices and changing-relationship diagnostics implemented for the observed Alpha Desk universe in `data.ts` / `crossAssetIntelligence.ts`. USDCAD summaries now show oil, WTI and original USDCAD signals side by side, without assuming inverse correlation. Full universe histories, real yields, policy expectations and rate differentials still need verified drivers and adapters.
11. **BLOCKED** — Historical/current correlations, residual standardization, empirical strength and persistence are computed/tested for the available pairs in `crossAssetIntelligence.ts`. Missing real-yield/NASDAQ and other requested histories prevent all examples; pair coverage and point-in-time persistence validation need extension.
12. **BLOCKED** — Tested `newsPriceDivergence` calculation in `newsIntelligence.ts` validates before/after timing, expected asset-specific impact, actual return and matched-horizon empirical strength. No live reaction adapter is connected. Needs permitted event-impact observations and verified reaction windows; existing general/crypto headlines are not treated as classified oil/equity impact.
13. **BLOCKED** — New oil-specific licensed news/sentiment panel explicitly unavailable; existing site news features preserved. Needs authorized relevant provider access, verified usage rights and an asset-impact classifier; market-data entitlement alone is insufficient.
14. **BLOCKED** — Asset-specific relevance, credibility, importance, recency, economic-impact weighting and canonical-event/source deduplication are implemented/tested in `newsIntelligence.ts`. `newsImpactReader.ts` accepts only a trusted server-registered, approved source adapter and propagates verified scores into research factors. No adapter is registered. Needs permission, actual classified observations and classifier validation; generic headline polarity is not substituted.
15. **BLOCKED** — Historical noise thresholds and improving/deteriorating/reversing news-momentum calculations are implemented/tested. The reader retains provider-specific history, appends only changed event-impact sets and defers failed refreshes. No live verified news history exists; persistence/provider integration and calibrated momentum require actual source observations. Repeated headlines are not independent catalysts.
16. **BLOCKED** — Existing macro calendar reused; compatible actual-minus-consensus, explicit K/M/B normalization and percentage-point differences implemented in `oilRules.ts`. The UI includes previous/revised fields, and `instrumentIntelligence.ts` maps explicit currency/country/event tags to assets. Full event/revision coverage, normalized historical surprises and OPEC/earnings completeness remain unverified; unsupported values stay unavailable.
17. **BLOCKED** — VIX momentum, 20/50-session averages, historical percentile and five volatility states implemented in `crossAssetIntelligence.ts`, with ATR/volatility from existing technicals. Complete volatility regime-change history and position-sizing/risk integration were not added; no VIX-only SHORT was introduced.
18. **BLOCKED** — Overlapping observed price-pattern regimes and supporting observations implemented, with unavailable confidence/momentum explicitly labelled. Growth acceleration/slowdown, credit spreads, US2Y, calibrated confidence and regime-change alerts need verified data and further implementation.
19. **BLOCKED** — Separate 5/20/60-session price momentum, acceleration and distribution-normalized 20-session research score implemented/tested for observed Alpha Desk histories, with at least 60 prior comparisons. Overlapping windows are explicitly descriptive, not independent backtest samples. Full-universe fundamental/news/volatility momentum requires additional histories and adapters.
20. **BLOCKED** — Verified NYSE/TSX/LSE holiday dates for 2026–27 and limited CME energy examples, plus tested display-only TP/SL/confidence/R:R rules in `holidayLiquidity.ts`. Complete Japan/Eurozone/FX calendars, yearly refresh and per-run enforcement for every emitted signal are not implemented. Needs authoritative product-specific schedules and an integrated, validated rollout; do not assume all markets share cash-equity closures.
21. **BLOCKED** — `decisionFramework.ts` implements the requested provisional 30/20/15/10/10/10/5 weights, directional bands, missing-factor withholding, shared-driver discounts, contribution reconciliation and risk/liquidity/event blockers. All are tested. Live activation is hard-disabled and recommendation remains WAIT / MONITOR: historical calibration, independent factor coverage and out-of-sample validation are still required. No score is called win probability.
22. **BLOCKED** — `instrumentIntelligence.ts` and `InstrumentResearchDetails.jsx` provide 133 instrument summaries with source/quote gaps, observed technicals, relevant events, known venue liquidity and research contributions. Missing fields remain unavailable; uncalibrated composites cannot authorize trades. Full histories, source adapters, calendar coverage and calibration are still incomplete.
23. **DONE** — Eight additive oil panels, source/freshness states, history selector and responsive layout implemented in `client/src/components/alphaDesk/OilIntelligence.jsx`, mounted by `AlphaDeskPage.jsx`. Public app and build checks pass; signed-in browser results are recorded below.
24. **BLOCKED** — Source caches implemented: weekly inventory checks cached 6h, monthly global checks 24h, failed refreshes deferred 15m, in-flight deduplication and stale last-good fallback; UI polls at most every 15m and preserves last good endpoint response. Monthly math uses a source-observation/revision hash and is not recomputed for unchanged observations. OPEC refresh and full per-panel publication metadata remain blocked by unavailable sources.
25. **BLOCKED** — 3M/6M/1Y/3Y/5Y/MAX source-history filters exist for EIA inventories and conditional global history. `historicalAnalysis.ts` implements a tested publication-time lead/lag comparator that refuses revised history without immutable vintage evidence. No complete live multi-source comparison was performed: verified global/OPEC vintages and matched WTI closes are still required; descriptive correlations are not causal or out-of-sample trading validation.
26. **DONE** — Source-observation alert candidates and thresholds in `oilRules.ts`; configurable, dismissible **in-page only** notices in `OilObservationAlerts.jsx` use stable source-period IDs. `oilAlertFilters.js` deduplicates IDs and applies inventory/deficit/surplus/acceleration/OPEC thresholds. Duplicate frontend Bloomberg notice removed; authenticated response contained one canonical notice. External email/push delivery was not added or claimed.
27. **DONE** — User-triggered AI explanation panel uses the existing paid analysis endpoint; server-side `oilExplanation` prompt in `server/prompts/analyzeSystemPrompts.ts` requires source fields, unknowns and conflicts. Oil evidence also enters the existing shared AI context and cache hash. No paid live model response was generated during verification; every model statement still requires normal model-output scrutiny.
28. **BLOCKED** — Automated arithmetic, source-missing, score, alignment, holiday and dedupe checks pass. Full live Bloomberg/global-monthly acceptance, all-instrument replay and point-in-time backtest cannot pass without the sources and unfinished integrations listed above. Detailed evidence follows.

## Acceptance evidence

- `npm run check`: passed.
- `npm run build`: passed; existing Browserslist age and large-bundle warnings remain.
- `node --import tsx --test server/alphaDesk/*.test.ts server/lib/marketDecisionContext.test.ts`:
   **35 tests passed, zero failures** in the completed final test run.
- Running workflow restarted successfully, server serving port 5000; no new
  startup application failure. Existing development Stripe/Resend credentials
  and server-side Binance geography limitations were not changed.
- Anonymous request to the oil endpoint returns HTTP 401, preserving the
  existing authentication boundary. The endpoint also uses `requireElite`.
- Final authenticated smoke check: oil endpoint HTTP200, existing overview
  HTTP200 with11 original assets,133 instrument summaries, unique alert IDs,
  one Bloomberg-unavailable notice. WTI and USDCAD retained their source
  quotes; LINK reused its existing Hyperliquid quote. US2Y had null price/source
  and null research score, not fabricated zeroes. Every sampled research
  recommendation was WAIT / MONITOR with liveActivation=false.
- Live EIA inventory retrieval and independent current-table comparison
  succeeded with the observations shown above.
- **28.3 latest three live monthly observations: BLOCKED**. No live global
  monthly series is available. Separately, explicitly synthetic test fixtures
  demonstrate the math: supply 102,101,99 minus demand 100,100,100 gives balances
  +2,+1,−1; momenta −1,−2; latest acceleration −2−(−1)=−1 mb/d.
  These fixtures are never used as live dashboard data.
- **28.4 normalization:** up to 120 prior aligned monthly changes, excluding
  the current observation. The 20th percentile of absolute changes is the
  noise threshold; the 80th percentile is the strong threshold. At least 12
  prior changes required. Score = 65% signed magnitude percentile + 15% signed
  acceleration percentile + 20% three-observation persistence, clamped to
  [−100,+100]. Stable noise scores zero. Tightening scores positive.
  Component weights, lookback, thresholds and balance tolerance are in
  `OIL_MOMENTUM_CONFIG`; this is not a win probability.
- **28.5:** pure-function agreement/conflict tests passed; original technical
  input unchanged.
- **28.6:** synthetic-date tests passed for US/UK/Canada Christmas 2026 and
  New Year 2027; Christmas Eve THIN; long example entry100/stop95/TP110/confidence80
  becomes stop94.5/TP108/confidence70. A short example whose adjusted TP1 R:R
  falls below1.20 becomes WAIT / MONITOR. STRONG labels are removed only in
  the display-only advisory; production-wide signal enforcement is BLOCKED.
- **28.7:** formulas operate on synchronized observed source closes, requiring
  complete requested windows. Today's potentially forming daily bar is
  excluded from research, without changing engine candle inputs. Exact
  real-window availability depends on each source's returned history.
- **28.8:** stable alert IDs and repeated-observation suppression tested;
  browser dismissal verification reported separately.
- **28.9:** missing Bloomberg/news does not prevent an EIA snapshot from
  assembling; no neutral sentiment is invented.

## Important limits and next requirements

1. Connect an authorized Bloomberg market-data/history service and separately
   verify news permission, or approve clearly labelled non-Bloomberg sources.
2. A registered EIA API key can activate the public global cross-check, but
   the full source contract must still be verified with the resulting data.
3. Complete the missing asset/news/calendar/scoring adapters and backtests
   before describing this as a universal production decision engine.
4. Authorize a separate release only after reviewing these limits.

## Signed-in browser verification and limits

One earlier development browser pass signed in using the existing, authorized test
identity without creating/resetting users or changing secrets. Findings:

- Alpha Desk loaded at `/alpha-desk`; existing asset monitor (11/11) and
  correlation matrix remained visible.
- All new oil panels and selected-instrument summaries rendered.
- Live inventory was 418,906; prior week417,797; weekly+1,109; 4-week+8,281;
  13-week−10,004 thousand barrels.
- 3M selected13 observations; MAX selected2,304; default1Y showed52.
- Bloomberg, global monthly and OPEC remained explicitly unavailable.
- USDCAD and BTC selection populated their existing snapshots; missing emitted
  direction/levels stayed unavailable instead of being fabricated.
- 20D/30D/60D/90D/120D controls were present; clicks on each matrix control
  were not tested.
- VIX/regime and relationship diagnostics rendered; uncalibrated regime
  confidence remained unavailable.
- A Bloomberg-unavailable notice remained dismissed after reload. The later
  review removed an additional synthetic frontend notice; final duplicate
  suppression was checked by unit tests and the authenticated API response.
- Economic event status and44 source observations were visible; every event
  field was not inspected.
- The AI explanation button was present; no paid model request was sent.
- Desktop2560×1440 and mobile390×844 rendered; mobile document width390
  equalled viewport width390 (no horizontal overflow).
- Two new display issues found by the check—excess decimal places in VIX
  percentile and raw momentum-object formatting—were corrected afterwards.
- Existing unrelated Face ID/cookie overlays and recurring Binance WebSocket
  errors were observed; they were not modified by this task.

Browser evidence: `ptoc0p` (signed-in dashboard), `4tghde` (inventory),
`9inw5b` (3M), `uf9j1x` (MAX), `19oasz` (mobile).

The later expanded selector, seven-factor details, extracted alerts/CSS and
monthly mixed chart passed final type/build/unit checks. A focused continuation
of the existing browser tester was refused by the platform because its connector
authority changed; no second tester was started. Those later interactions and
a paid AI explanation were therefore **not browser-verified**. The latest
unauthenticated mobile screenshot rendered the landing/sign-in boundary
normally without application console errors. The authenticated API smoke
check above verifies the new response fields, not the full private UI journey.
