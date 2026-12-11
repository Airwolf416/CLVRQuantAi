// Pre-send quality & safety guards for Elite Brief and Market Commentary.
// Prevents:
//   1. Leaked internal generation/prompt instructions in rendered email or web bodies.
//   2. Empty commentary sections (heading with only a bias tag and/or snapshot line).
//   3. N/A or missing prices paired with a change %.

export const FORBIDDEN_INTERNAL_INSTRUCTION_PHRASES = [
  "Recipient local date",
  "Prioritize the Americas",
  "never invent",
  "Regional focus is based",
  "State the quote timestamp",
] as const;

export interface InternalInstructionCheckResult {
  ok: boolean;
  blocked: boolean;
  matchedPhrases: string[];
}

/**
 * Pre-send guard: blocks the send and logs an error if a rendered email/web
 * body contains any internal generation instruction phrase.
 */
export function checkRenderedBriefForLeakedInstructions(
  renderedBody: string,
  options: { logger?: Pick<Console, "error">; label?: string } = {},
): InternalInstructionCheckResult {
  const logger = options.logger ?? console;
  const label = options.label ?? "brief";
  const haystack = String(renderedBody || "");
  const lower = haystack.toLowerCase();

  const matchedPhrases = FORBIDDEN_INTERNAL_INSTRUCTION_PHRASES.filter((phrase) =>
    lower.includes(phrase.toLowerCase()),
  );

  if (matchedPhrases.length > 0) {
    if (logger && typeof logger.error === "function") {
      logger.error(
        `[daily-brief] BRIEF_SEND_BLOCKED_INTERNAL_INSTRUCTIONS label=${label} matched=${matchedPhrases.join(" | ")}`,
      );
    }
    return {
      ok: false,
      blocked: true,
      matchedPhrases: [...matchedPhrases],
    };
  }

  return { ok: true, blocked: false, matchedPhrases: [] };
}

/**
 * Strip any leaked internal instruction lines from text (defense in depth for
 * web/API rendering if a model ever echoes prompt instructions).
 */
export function stripLeakedInstructionLines(text: unknown): string {
  const raw = String(text ?? "");
  if (!raw) return "";
  return raw
    .split(/\n+/)
    .filter((line) => {
      const lower = line.toLowerCase();
      return !FORBIDDEN_INTERNAL_INSTRUCTION_PHRASES.some((phrase) =>
        lower.includes(phrase.toLowerCase()),
      );
    })
    .join("\n")
    .trim();
}

/**
 * Returns true ONLY if a commentary section contains real generated prose
 * beyond a bias tag (e.g. "🟢 Bullish bias.") and/or an appended "Snapshot: ..." line.
 */
export function hasSubstantiveCommentaryText(text: unknown): boolean {
  if (typeof text !== "string") return false;
  let s = text.trim();
  if (!s) return false;

  // Remove any appended "Snapshot: ..." segment(s)
  s = s.replace(/Snapshot:[\s\S]*$/gi, " ");
  // Remove standalone bias / risk tags (e.g. "🟢 Bullish bias.", "🟡 Neutral bias", "🔴 Bearish bias.")
  s = s.replace(
    /(?:🟢|🟡|🔴|⚪|🔵|🟠)?\s*\b(?:strongly\s+|mildly\s+|slightly\s+|cautiously\s+)?(?:bullish|bearish|neutral|mixed|cautious|constructive|defensive|range[\s-]?bound|sideways|risk[\s-]?(?:on|off))\s+bias\b\.?/gi,
    " ",
  );
  // Remove bare "bias" / risk indicator emoji fragments
  s = s.replace(/[🟢🟡🔴⚪🔵🟠]/g, " ");
  s = s.replace(/\bbias\b/gi, " ");
  // Remove punctuation and collapse whitespace
  const cleaned = s.replace(/[^a-zA-Z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length < 12) return false;
  const words = cleaned.split(" ").filter((w) => w.length >= 2);
  return words.length >= 2;
}

/**
 * Returns true when an instrument's price is missing, N/A, dash, NaN, or <= 0.
 * Used to ensure we NEVER display an N/A price alongside a change %.
 */
export function isMissingPrice(price: unknown, priceValue?: unknown): boolean {
  if (priceValue !== undefined && priceValue !== null && priceValue !== "") {
    const pv = Number(priceValue);
    if (!Number.isFinite(pv) || pv <= 0) return true;
  }
  const str = String(price ?? "").trim();
  if (!str) return true;
  if (/^(?:n\/?a|—|-|–|null|undefined|\$?nan|unavailable)$/i.test(str)) return true;
  const numeric = Number(str.replace(/[$€£¥,\s]/g, ""));
  return !Number.isFinite(numeric) || numeric <= 0;
}
