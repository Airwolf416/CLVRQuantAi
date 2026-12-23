---
name: Signal expectancy diagnostics (ai_signal_log)
description: Empirical findings on why raw scanner signal expectancy is negative and which filter survives out-of-sample. Re-derive from fresh data before acting — dataset-dependent.
---

# Raw scanner-signal expectancy is negative; the conviction score inverts above ~50

**As of the ~1,260-resolved-signal snapshot (2026-04-16 → 2026-06-05) in the dev `ai_signal_log`.** Numbers will drift; re-run the diagnostic on current data before relying on them. The *shape* of the finding is the durable part.

- Equal-weight, 1u-notional baseline is a losing system: ~35% win rate, profit factor ~0.74, expectancy ~-0.29%/trade. Payoff ratio ~1.34 needs ~43% WR to break even; actual is well below.
- **Conviction is well-behaved up to 50, then inverts.** Buckets improve monotonically (conv 40-50 ≈ break-even, PF ~0.94) but the 50+ band collapses (PF ~0.40 at 50-60, ~0.13 at 60-80, WR ~11%).
  - **Mechanism (why the high-conviction band is toxic):** vs the <50 cohort, the 50+ cohort runs *higher leverage* (2x share drops ~96%→~65%, with a 3x–8x tail), *shorter holds* (median ~9h vs ~20h), and *concentrates in illiquid high-beta alts* (TIA/SEI/ONDO/JUP). The score is rewarding leverage-escalation + short-hold-alt setups, which are exactly the negative-EV ones.
- **A simple filter flips it and holds out-of-sample:** conviction in [30,50) AND leverage = 2x AND token in a train-derived positive-expectancy whitelist (majors + a few alts like ONDO/HYPE/WIF/BTC/ETH/BNB/JUP). On the held-out 40% it gave PF ~1.41 (n~102, WR ~48%); throttling to top-3/day pushed PF higher on a smaller n. This is consistent with the project's stated move to a deterministic scorer + edge-policy SUPPRESS/INVERT.

**Why this matters:** the edge is in *selection and risk caps*, not in the directional call — direction is roughly symmetric (LONG/SHORT PF both ~0.72–0.75). Leaks are: the 50+ conviction band, leverage >2x, and a handful of illiquid alts.

**How to apply:** treat conviction>50 and leverage>2x as risk flags, not green lights. The log has no MFE/MAE per trade, so trailing-exit / "let winners run" hypotheses can't be backtested yet — logging MFE going forward is the prerequisite.

**Gotcha:** `hold_hours` and `realized_R` are NOT columns on `ai_signal_log`; they are derived (hold = resolved-created; R = pnl_pct / planned-risk%). Backtest scripts that `SELECT` them from the table will fail — feed them the derived CSV export instead.

## These findings are now WIRED LIVE (June 2026) — `server/lib/empiricalFilters.ts`

Three flag-gated levers (all default ON) inject the above into the live signal path at `/api/ai/analyze` (hardenTradeIdeas), `/api/kronos`, and `/api/chart-ai`. Flags live in `server/lib/featureFlags.ts` (`EMPIRICAL_LEVERAGE_CAP_ENABLED`, `CONVICTION_TAIL_SUPPRESS_ENABLED`, `TOKEN_SOFT_GATE_ENABLED`, `CHART_AI_CONFIDENCE_WARNING_ENABLED`).

**Non-obvious decisions (the durable part):**
- **Downweight ≠ drop.** `recalibrateConviction` already caps raw≥50 conviction to 40 for NORMAL/CAUTION but the trade still FIRES. The new conviction-tail rule DROPS instead, and it keys on the **RAW pre-recalibration** conviction — otherwise the cap hides the toxic input from the filter. **Why:** the 50+ band is net-losing; capping its size isn't enough, it must be removed.
- **PREFERRED verdicts are exempt** from tail-suppress (proven ≥60% WR is real edge, not unverified over-confidence) — mirrors recalibrate's own PREFERRED carve-out.
- **Off-list is SOFT but not immune.** Token gate only down-weights off-list crypto (conviction capped 40, `off-list` flag) — it never drops "for being off-list." But an off-list coin can still be dropped by the **independent** conviction-tail rule (same as any coin). "Soft, nothing hidden" = we don't hide it *for the token reason*, not "never filtered."
- **Scope = crypto only.** The evidence is crypto; equities/forex/commodities are left untouched (analyze gates on `cls==="crypto"`; kronos is all-crypto). Chart AI gets only a non-blocking caution (>50 confidence), never a drop.
- **Parse confidence defensively.** Use `parseConfidencePct` (handles `"55%"` strings, NaN→fail-open). Tail-suppress fails OPEN on unparseable conviction (keep the trade) rather than coercing a missing value into a false suppress.

## Gate compatibility and score interpretation

Treat the empirical conviction band as a selection-score scale, not a calibrated probability of winning. A policy change must prove that a valid cohort can pass the entire sequence of filters in both directions; testing each filter independently is insufficient.

**Why:** Rejecting ordinary crypto at raw conviction >=50 while requiring >=50 after multiplicative deductions makes the accepted set empty. Repeated “no setups” in that configuration is a structural policy conflict, not evidence that markets lack opportunities. Historical cohort findings alone also do not establish the profitability of newly admitted live candidates.

**How to apply:** Keep empirical and standard score scales explicit. In scanners retaining the empirical policy, use its existing cohort's lower boundary for the post-deduction check; preserve deductions and the upper-tail veto. Keep the standard floor for other assets, exempt PREFERRED verdicts, and disabled-tail mode. Test viable LONG/SHORT cases alongside below-floor, high-tail, missing-data, chase/crowding, and invalid-score rejections before releasing. The owner subsequently specified a different Trade Ideas-only floor: Alpha Desk Risk-Off SHORT at 30%, all other directions/regimes at 50%, with rejected candidates visible as non-approved research. Do not propagate that override to Kronos or other scanners.

## Trade Ideas research scope

The owner explicitly wants below-gate Trade Ideas displayed instead of hidden, without changing the crypto table, Elite Brief, Market Commentary, or receptionist.

**Why:** The user requested visibility into evaluated candidates, not permission to treat rejected plans as approved signals. The Trade Ideas-only floor intentionally differs from the older empirical cohort policy.

**How to apply:** Preserve rejection reasons and distinguish research from passing cards in the response, UI, logging, and alerts. Read the minimum's regime from existing Alpha Desk risk tone without rewriting its detector; keep conviction computations and deductions unchanged.
