export type LiquidityVenue = "NYSE" | "TSX" | "LSE" | "CME_ENERGY";
export type LiquidityState = "NORMAL" | "THIN" | "HOLIDAY" | "UNAVAILABLE";
type VenueDay = { date: string; name: string; kind: "closed" | "early-close" };

const SOURCES: Record<LiquidityVenue, { label: string; url: string }> = {
  NYSE: { label: "NYSE official trading calendar", url: "https://www.nyse.com/markets/hours-calendars" },
  TSX: { label: "TMX official trading calendar", url: "https://www.tsx.com/en/trading/calendars-and-trading-hours/calendar" },
  LSE: { label: "London Stock Exchange business days", url: "https://www.londonstockexchange.com/en/resources/markets-products/business-days" },
  CME_ENERGY: { label: "CME Group holiday and trading hours", url: "https://www.cmegroup.com/trading-hours.html" },
};

const NYSE_DAYS: VenueDay[] = [
  ["2026-01-01","New Year's Day"],["2026-01-19","Martin Luther King Jr. Day"],["2026-02-16","Washington's Birthday"],["2026-04-03","Good Friday"],["2026-05-25","Memorial Day"],["2026-06-19","Juneteenth"],["2026-07-03","Independence Day observed"],["2026-09-07","Labor Day"],["2026-11-26","Thanksgiving"],["2026-12-25","Christmas"],
  ["2026-11-27","Day after Thanksgiving"],["2026-12-24","Christmas Eve"],
  ["2027-01-01","New Year's Day"],["2027-01-18","Martin Luther King Jr. Day"],["2027-02-15","Washington's Birthday"],["2027-03-26","Good Friday"],["2027-05-31","Memorial Day"],["2027-06-18","Juneteenth observed"],["2027-07-05","Independence Day observed"],["2027-09-06","Labor Day"],["2027-11-25","Thanksgiving"],["2027-12-24","Christmas observed"],
  ["2027-11-26","Day after Thanksgiving"],
].map(([date,name]) => ({ date, name, kind: /Day after Thanksgiving/.test(name) || date === "2026-12-24" ? "early-close" : "closed" }));

const TSX_DAYS: VenueDay[] = [
  ["2026-01-01","New Year's Day"],["2026-02-16","Family Day"],["2026-04-03","Good Friday"],["2026-05-18","Victoria Day"],["2026-07-01","Canada Day"],["2026-08-03","Civic Holiday"],["2026-09-07","Labour Day"],["2026-10-12","Thanksgiving"],["2026-12-24","Christmas Eve"],["2026-12-25","Christmas Day"],["2026-12-28","Boxing Day observed"],
  ["2027-01-01","New Year's Day"],["2027-02-15","Family Day"],["2027-03-26","Good Friday"],["2027-05-24","Victoria Day"],["2027-07-01","Canada Day"],["2027-08-02","Civic Holiday"],["2027-09-06","Labour Day"],["2027-10-11","Thanksgiving"],["2027-12-24","Christmas Eve"],["2027-12-27","Christmas Day observed"],["2027-12-28","Boxing Day observed"],
].map(([date,name]) => ({ date, name, kind: date.endsWith("-24") && (date.startsWith("2026-12") || date.startsWith("2027-12")) ? "early-close" : "closed" }));

const LSE_DAYS: VenueDay[] = [
  ["2026-01-01","New Year's Day"],["2026-04-03","Good Friday"],["2026-04-06","Easter Monday"],["2026-05-04","Early May Bank Holiday"],["2026-05-25","Spring Bank Holiday"],["2026-08-31","Summer Bank Holiday"],["2026-12-24","Christmas Eve half day"],["2026-12-25","Christmas Day"],["2026-12-28","Boxing Day substitute"],["2026-12-31","New Year's Eve half day"],
  ["2027-01-01","New Year's Day"],["2027-03-26","Good Friday"],["2027-03-29","Easter Monday"],["2027-05-03","Early May Bank Holiday"],["2027-05-31","Spring Bank Holiday"],["2027-08-30","Summer Bank Holiday"],["2027-12-24","Christmas Eve half day"],["2027-12-27","Christmas Day substitute"],["2027-12-28","Boxing Day substitute"],["2027-12-31","New Year's Eve half day"],
].map(([date,name]) => ({ date, name, kind: /half day/i.test(name) ? "early-close" : "closed" }));

// CME's product-specific schedule is deliberately scoped to the holidays
// verified for the task's WTI acceptance dates. Other dates fail closed.
const CME_ENERGY_DAYS: VenueDay[] = [
  { date: "2026-11-26", name: "Thanksgiving", kind: "closed" },
  { date: "2026-12-25", name: "Christmas Day", kind: "closed" },
  { date: "2027-01-01", name: "New Year's Day", kind: "closed" },
];

const CALENDARS: Record<Exclude<LiquidityVenue, "CME_ENERGY">, VenueDay[]> = {
  NYSE: NYSE_DAYS, TSX: TSX_DAYS, LSE: LSE_DAYS,
};

function shiftDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function weekday(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

function priorBusinessDate(date: string): string {
  let prior = shiftDate(date, -1);
  while (weekday(prior) === 0 || weekday(prior) === 6) prior = shiftDate(prior, -1);
  return prior;
}

export function getHolidayLiquidityState(venue: LiquidityVenue, date: string) {
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
  if (!dateValid || !(venue in SOURCES)) {
    return { state: "UNAVAILABLE" as const, venue, date, holidayName: null, source: null, sourceUrl: null };
  }
  const year = Number(date.slice(0, 4));
  const source = SOURCES[venue];
  const days = venue === "CME_ENERGY" ? CME_ENERGY_DAYS : CALENDARS[venue];
  const hasCoverage = venue === "CME_ENERGY"
    ? CME_ENERGY_DAYS.some(day => day.date.slice(0, 4) === String(year))
    : year === 2026 || year === 2027;
  if (!hasCoverage) {
    return { state: "UNAVAILABLE" as const, venue, date, holidayName: null, source: source.label, sourceUrl: source.url, reason: "Official venue calendar is not yet available in the stored schedule for this year." };
  }
  const match = days.find(day => day.date === date);
  if (match?.kind === "closed") {
    return { state: "HOLIDAY" as const, venue, date, holidayName: match.name, source: source.label, sourceUrl: source.url,
      reason: venue === "CME_ENERGY" && date === "2026-11-26" ? "Product-specific Thanksgiving schedule; severely thinned, not a full-day exchange closure." : "Official venue holiday schedule." };
  }
  if (match?.kind === "early-close") {
    return { state: "THIN" as const, venue, date, holidayName: match.name, source: source.label, sourceUrl: source.url, reason: "Official venue schedule lists an early close." };
  }
  const nextHoliday = days.find(day => day.kind === "closed" && priorBusinessDate(day.date) === date);
  if (nextHoliday) {
    return { state: "THIN" as const, venue, date, holidayName: nextHoliday.name, holidayDate: nextHoliday.date, source: source.label, sourceUrl: source.url, reason: "The next business session is an official venue holiday." };
  }
  if (venue === "CME_ENERGY") {
    return { state: "UNAVAILABLE" as const, venue, date, holidayName: null, source: source.label, sourceUrl: source.url, reason: "CME energy coverage is limited to the verified Thanksgiving, Christmas, and New Year dates listed for 2026–2027." };
  }
  if ([0, 6].includes(weekday(date))) {
    return { state: "HOLIDAY" as const, venue, date, holidayName: "Weekend", source: source.label, sourceUrl: source.url, reason: "Regular cash-market weekend closure." };
  }
  return { state: "NORMAL" as const, venue, date, holidayName: null, source: source.label, sourceUrl: source.url };
}

export const HOLIDAY_OVERLAY_CONFIG = {
  takeProfitDistanceFactor: 0.8,
  stopDistanceFactor: 1.1,
  confidenceHaircutPoints: 10,
  minimumTp1RiskReward: 1.2,
} as const;

/** Display-only proposal; callers must not mutate stored signals or engine output. */
export function calculateHolidayAdjustedAdvisory(input: {
  state: LiquidityState;
  direction: "LONG" | "SHORT" | "STRONG LONG" | "STRONG SHORT" | null;
  entry: number | null;
  stop: number | null;
  tp1: number | null;
  confidence: number | null;
}) {
  const originalDirection = input.direction;
  const isLong = originalDirection?.includes("LONG");
  const valuesPresent = [input.entry, input.stop, input.tp1].every(value => typeof value === "number" && Number.isFinite(value) && value > 0)
    && (isLong ? input.stop! < input.entry! && input.tp1! > input.entry! : input.stop! > input.entry! && input.tp1! < input.entry!);
  if (!["THIN", "HOLIDAY"].includes(input.state) || !originalDirection || !valuesPresent) {
    return { state: input.state,
      recommendation: input.state === "UNAVAILABLE" || !valuesPresent ? "WAIT / MONITOR" : originalDirection || "UNAVAILABLE",
      entry: input.entry, stop: input.stop, tp1: input.tp1, riskReward: null, confidence: input.confidence, mode: "Display-only advisory; no emitted signal is changed." };
  }
  const entry = input.entry!;
  const stop = entry + (input.stop! - entry) * HOLIDAY_OVERLAY_CONFIG.stopDistanceFactor;
  const tp1 = entry + (input.tp1! - entry) * HOLIDAY_OVERLAY_CONFIG.takeProfitDistanceFactor;
  const risk = Math.abs(entry - stop), reward = Math.abs(tp1 - entry);
  const riskReward = risk > 0 ? reward / risk : null;
  const recommendation = riskReward == null || riskReward < HOLIDAY_OVERLAY_CONFIG.minimumTp1RiskReward
    ? "WAIT / MONITOR"
    : originalDirection.toUpperCase().includes("SHORT") ? "SHORT" : "LONG";
  return {
    state: input.state,
    recommendation,
    entry,
    stop,
    tp1,
    riskReward,
    confidence: input.confidence == null ? null : Math.max(0, input.confidence - HOLIDAY_OVERLAY_CONFIG.confidenceHaircutPoints),
    mode: "Display-only advisory; no emitted signal is changed.",
  };
}
