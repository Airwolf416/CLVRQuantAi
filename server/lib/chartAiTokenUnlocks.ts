// Named, verifiable token-unlock lookup and 2-source cross-checker for Chart AI.
//
// Primary named sources: CoinGlass, Tokenomist, CryptoRank, CoinMarketCap,
// with Vestream as an additional live-reachable cross-check source when
// Tokenomist/CryptoRank/CMC return bot-protection 403/404.
//
// Cross-check rule:
// - Compare two named sources for the upcoming unlock.
// - If the two sources differ by more than 10%, use the lower figure and flag
//   the disagreement explicitly in the output instead of stating one number as fact.

export interface TokenUnlockReading {
  source: "CoinGlass" | "Tokenomist" | "CryptoRank" | "CoinMarketCap" | "Vestream" | string;
  url: string;
  symbol: string;
  date: string; // ISO YYYY-MM-DD when parseable, else raw date string
  amountTokens: number; // exact token count, e.g. 127_600_000
  amountDisplay: string; // e.g. "127.60M STRK"
  pctOfSupply?: number | null;
  pctBasis?: string | null; // e.g. "total supply" | "released supply"
}

export interface TokenUnlockConsensus {
  symbol: string;
  verified: boolean;
  date: string | null;
  amount_tokens: number | null;
  amount_display: string | null;
  sources: Array<{
    source: string;
    url: string;
    date: string;
    amount_tokens: number;
    amount_display: string;
  }>;
  discrepancy_pct: number | null;
  disagreement_flagged: boolean;
  disagreement_note: string | null;
  citation: string;
  summary: string;
}

const SLUG_MAP: Record<string, { tokenomist: string; cryptorank: string; cmc: string }> = {
  STRK: { tokenomist: "starknet", cryptorank: "starknet", cmc: "starknet-token" },
  ARB: { tokenomist: "arbitrum", cryptorank: "arbitrum", cmc: "arbitrum" },
  OP: { tokenomist: "optimism", cryptorank: "optimism", cmc: "optimism-ethereum" },
  APT: { tokenomist: "aptos", cryptorank: "aptos", cmc: "aptos" },
  SUI: { tokenomist: "sui", cryptorank: "sui", cmc: "sui" },
  SEI: { tokenomist: "sei-network", cryptorank: "sei-network", cmc: "sei" },
  TIA: { tokenomist: "celestia", cryptorank: "celestia", cmc: "celestia" },
  JUP: { tokenomist: "jupiter", cryptorank: "jupiter", cmc: "jupiter-ag" },
  WLD: { tokenomist: "worldcoin", cryptorank: "worldcoin", cmc: "worldcoin-org" },
  ENA: { tokenomist: "ethena", cryptorank: "ethena", cmc: "ethena" },
  ONDO: { tokenomist: "ondo-finance", cryptorank: "ondo-finance", cmc: "ondo-finance" },
  PYTH: { tokenomist: "pyth-network", cryptorank: "pyth-network", cmc: "pyth-network" },
  ZRO: { tokenomist: "layerzero", cryptorank: "layerzero", cmc: "layerzero" },
  ZK: { tokenomist: "zksync", cryptorank: "zksync", cmc: "zksync" },
  EIGEN: { tokenomist: "eigenlayer", cryptorank: "eigenlayer", cmc: "eigenlayer" },
  HYPE: { tokenomist: "hyperliquid", cryptorank: "hyperliquid", cmc: "hyperliquid" },
};

const MONTH_MAP: Record<string, string> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const unlockCache = new Map<string, { ts: number; data: TokenUnlockConsensus | null }>();

export function normalizeCryptoSymbol(raw: string): string {
  return String(raw || "")
    .toUpperCase()
    .replace(/^XYZ:/, "")
    .replace(/[-/]?USDT$|[-/]?USDC$|[-/]?USD$|[-/]?PERP$/i, "")
    .trim();
}

export function parseTokenAmount(amountStr: string): number | null {
  const m = String(amountStr || "").trim().match(/^([\d,]+(?:\.\d+)?)\s*([KMB])?$/i);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base) || base <= 0) return null;
  const suffix = (m[2] || "").toUpperCase();
  const mult = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "K" ? 1e3 : 1;
  return base * mult;
}

export function formatTokenAmount(tokens: number, symbol: string): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return `0 ${symbol}`;
  if (tokens >= 1e9) return `${(tokens / 1e9).toFixed(2)}B ${symbol}`;
  if (tokens >= 1e6) return `${(tokens / 1e6).toFixed(2)}M ${symbol}`;
  if (tokens >= 1e3) return `${(tokens / 1e3).toFixed(1)}K ${symbol}`;
  return `${Math.round(tokens)} ${symbol}`;
}

function normalizeDateToIso(raw: string): string {
  const s = String(raw || "").trim();
  const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (dmy) {
    const mm = MONTH_MAP[dmy[2].toLowerCase()];
    if (mm) return `${dmy[3]}-${mm}-${String(dmy[1]).padStart(2, "0")}`;
  }
  const mdy = s.match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (mdy) {
    const mm = MONTH_MAP[mdy[1].toLowerCase()];
    if (mm) return `${mdy[3]}-${mm}-${String(mdy[2]).padStart(2, "0")}`;
  }
  return s;
}

export function parseCoinGlassUnlockHtml(html: string, symbol: string, url: string): TokenUnlockReading | null {
  const sym = normalizeCryptoSymbol(symbol);
  // Matches: "The next STRK unlock is on 2026-12-15: 127.60M STRK (1.25% of total supply)"
  const re = new RegExp(
    `next\\s+${sym}\\s+unlock\\s+is\\s+on\\s+(\\d{4}-\\d{2}-\\d{2})\\s*:\\s*([\\d,.]+\\s*[KMB]?)\\s*${sym}(?:\\s*\\(([\\d.]+)%\\s+of\\s+([^)]+)\\))?`,
    "i",
  );
  const m = html.match(re);
  if (!m) return null;
  const amountTokens = parseTokenAmount(m[2]);
  if (!amountTokens) return null;
  return {
    source: "CoinGlass",
    url,
    symbol: sym,
    date: normalizeDateToIso(m[1]),
    amountTokens,
    amountDisplay: formatTokenAmount(amountTokens, sym),
    pctOfSupply: m[3] ? Number(m[3]) : null,
    pctBasis: m[4] ? m[4].trim() : null,
  };
}

export function parseTokenomistUnlockHtml(html: string, symbol: string, url: string): TokenUnlockReading | null {
  const sym = normalizeCryptoSymbol(symbol);
  // Matches patterns like: "December 15, 2026, releasing 127.00M STRK (3.15% of released supply)"
  const re = new RegExp(
    `([A-Za-z]+\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2})[^\\n<]{0,60}?([\\d,.]+\\s*[KMB])\\s*${sym}(?:\\s*\\(([\\d.]+)%\\s+of\\s+([^)]+)\\))?`,
    "i",
  );
  const m = html.match(re);
  if (!m) return null;
  const amountTokens = parseTokenAmount(m[2]);
  if (!amountTokens) return null;
  return {
    source: "Tokenomist",
    url,
    symbol: sym,
    date: normalizeDateToIso(m[1]),
    amountTokens,
    amountDisplay: formatTokenAmount(amountTokens, sym),
    pctOfSupply: m[3] ? Number(m[3]) : null,
    pctBasis: m[4] ? m[4].trim() : null,
  };
}

export function parseVestreamUnlockHtml(html: string, symbol: string, url: string): TokenUnlockReading | null {
  const sym = normalizeCryptoSymbol(symbol);
  // Matches: >15 Dec 2026</div><div ...>127.00M STRK</div> or table row >15 Dec 2026</td><td ...>127.00M<!-- --> <!-- -->STRK</td>
  const clean = html.replace(/<!--[\s\S]*?-->/g, "");
  const re = new RegExp(
    `>(\\d{1,2}\\s+[A-Za-z]{3,9}\\s+\\d{4})<\\/[^>]+>\\s*<[^>]+>\\s*([\\d,.]+\\s*[KMB])\\s+${sym}<`,
    "i",
  );
  const m = clean.match(re);
  if (!m) return null;
  const amountTokens = parseTokenAmount(m[2]);
  if (!amountTokens) return null;
  return {
    source: "Vestream",
    url,
    symbol: sym,
    date: normalizeDateToIso(m[1]),
    amountTokens,
    amountDisplay: formatTokenAmount(amountTokens, sym),
    pctOfSupply: null,
    pctBasis: null,
  };
}

/**
 * Resolve consensus across 1+ named unlock sources.
 * If 2+ sources disagree by > 10%, uses the LOWER figure and flags the disagreement.
 */
export function resolveTokenUnlockConsensus(
  symbol: string,
  readings: TokenUnlockReading[],
  options: { disagreementThresholdPct?: number } = {},
): TokenUnlockConsensus {
  const sym = normalizeCryptoSymbol(symbol);
  const threshold = options.disagreementThresholdPct ?? 10;
  const valid = readings.filter(
    (r) => r && Number.isFinite(r.amountTokens) && r.amountTokens > 0 && r.source,
  );

  if (valid.length === 0) {
    return {
      symbol: sym,
      verified: false,
      date: null,
      amount_tokens: null,
      amount_display: null,
      sources: [],
      discrepancy_pct: null,
      disagreement_flagged: false,
      disagreement_note: null,
      citation: "unverified (no named unlock source reachable)",
      summary: `No verified upcoming token unlock found for ${sym} from named sources.`,
    };
  }

  // Group by the earliest/primary reading's date when multiple sources agree on date
  const primary = valid[0];
  const sameDate = valid.filter((r) => !r.date || !primary.date || r.date === primary.date);
  const pool = sameDate.length >= 2 ? sameDate : valid;

  const amounts = pool.map((r) => r.amountTokens);
  const minAmt = Math.min(...amounts);
  const maxAmt = Math.max(...amounts);
  const discrepancyPct =
    pool.length >= 2 && maxAmt > 0
      ? Math.round(((maxAmt - minAmt) / maxAmt) * 1000) / 10
      : null;

  const disagreementFlagged = discrepancyPct !== null && discrepancyPct > threshold;
  const chosenTokens = minAmt;
  const chosenDisplay = formatTokenAmount(chosenTokens, sym);
  const dateStr = primary.date || null;

  const sourceList = pool.map((r) => ({
    source: r.source,
    url: r.url,
    date: r.date,
    amount_tokens: r.amountTokens,
    amount_display: r.amountDisplay,
  }));

  const sourceBreakdown = sourceList
    .map((s) => `${s.source}: ${s.amount_display}`)
    .join(", ");

  let disagreementNote: string | null = null;
  let summary: string;

  if (disagreementFlagged) {
    disagreementNote = `Unlock source disagreement (${discrepancyPct}% > ${threshold}%): ${sourceBreakdown} — using lower figure ${chosenDisplay}`;
    summary = `${dateStr || "Upcoming"} ${sym} unlock: ${chosenDisplay} (lower figure used; source disagreement flagged — ${sourceBreakdown})`;
  } else if (sourceList.length >= 2) {
    summary = `${dateStr || "Upcoming"} ${sym} unlock: ~${Math.round(chosenTokens / 1e6)}M ${sym} (${chosenDisplay}; cross-checked via ${sourceBreakdown})`;
  } else {
    summary = `${dateStr || "Upcoming"} ${sym} unlock: ${chosenDisplay} (source: ${sourceList[0].source}; second-source cross-check unavailable)`;
  }

  return {
    symbol: sym,
    verified: true,
    date: dateStr,
    amount_tokens: chosenTokens,
    amount_display: chosenDisplay,
    sources: sourceList,
    discrepancy_pct: discrepancyPct,
    disagreement_flagged: disagreementFlagged,
    disagreement_note: disagreementNote,
    citation: sourceBreakdown,
    summary,
  };
}

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/json",
};

/**
 * Fetch and cross-check live token unlock data for a crypto symbol from named
 * sources (CoinGlass primary, cross-checked against Tokenomist / Vestream).
 */
export async function fetchVerifiedTokenUnlock(
  symbol: string,
  options: { fetcher?: typeof fetch; bypassCache?: boolean } = {},
): Promise<TokenUnlockConsensus | null> {
  const sym = normalizeCryptoSymbol(symbol);
  if (!sym || sym.length < 2 || sym.length > 12) return null;

  const now = Date.now();
  if (!options.bypassCache) {
    const cached = unlockCache.get(sym);
    if (cached && now - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const doFetch = options.fetcher ?? fetch;
  const readings: TokenUnlockReading[] = [];

  const tryFetchText = async (url: string): Promise<string | null> => {
    try {
      const res = await doFetch(url, {
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  };

  // 1. CoinGlass (named primary source)
  const cgUrl = `https://www.coinglass.com/currencies/${encodeURIComponent(sym)}/vesting`;
  const cgHtml = await tryFetchText(cgUrl);
  if (cgHtml) {
    const parsed = parseCoinGlassUnlockHtml(cgHtml, sym, cgUrl);
    if (parsed) readings.push(parsed);
  }

  // 2. Tokenomist (named cross-check source)
  const slug = SLUG_MAP[sym];
  if (slug?.tokenomist) {
    const tmUrl = `https://tokenomist.ai/${slug.tokenomist}/tokenomics`;
    const tmHtml = await tryFetchText(tmUrl);
    if (tmHtml) {
      const parsed = parseTokenomistUnlockHtml(tmHtml, sym, tmUrl);
      if (parsed) readings.push(parsed);
    }
  }

  // 3. Vestream fallback cross-check when Tokenomist is Cloudflare-blocked
  if (readings.length < 2) {
    const vsUrl = `https://www.vestream.io/tokens/${encodeURIComponent(sym.toLowerCase())}`;
    const vsHtml = await tryFetchText(vsUrl);
    if (vsHtml) {
      const parsed = parseVestreamUnlockHtml(vsHtml, sym, vsUrl);
      if (parsed) readings.push(parsed);
    }
  }

  if (readings.length === 0) {
    unlockCache.set(sym, { ts: now, data: null });
    return null;
  }

  const consensus = resolveTokenUnlockConsensus(sym, readings);
  unlockCache.set(sym, { ts: now, data: consensus });
  return consensus;
}

/**
 * Reconcile any token-unlock claims in Chart AI's reasoning/news_context against
 * the verified multi-source consensus. Replaces wrong/unverified unlock amounts
 * with the verified figure + source citation, flags >10% source disagreements,
 * and marks unlock claims "unverified" when no named source could confirm them.
 */
export function reconcileNarrativeUnlockClaims(
  analysis: any,
  unlock: TokenUnlockConsensus | null,
): any {
  if (!analysis || typeof analysis !== "object") return analysis;

  const warnings: string[] = Array.isArray(analysis.warnings) ? [...analysis.warnings] : [];
  const hasUnlockMention = (text: unknown) =>
    typeof text === "string" && /\bunlock(?:s|ed|ing)?\b/i.test(text);

  const mentionsUnlock =
    hasUnlockMention(analysis.reasoning) || hasUnlockMention(analysis.news_context);

  const next = { ...analysis, warnings };

  if (unlock && unlock.verified && unlock.amount_tokens) {
    next.token_unlock = unlock;
    if (unlock.disagreement_flagged && unlock.disagreement_note) {
      if (!warnings.includes(unlock.disagreement_note)) {
        warnings.push(unlock.disagreement_note);
      }
    }

    // Rewrite any mismatched token amount mentioned alongside "unlock"
    const fixUnlockText = (text: unknown): unknown => {
      if (typeof text !== "string" || !hasUnlockMention(text)) return text;
      const sym = unlock.symbol;
      const amountRe = new RegExp(
        `(~?\\d+(?:\\.\\d+)?\\s*[KMB]\\s*(?:${sym}\\s*)?)(?=[^.\\n]{0,40}\\bunlock)|(\\bunlock[^.\\n]{0,40}?)(~?\\d+(?:\\.\\d+)?\\s*[KMB]\\s*(?:${sym})?)`,
        "gi",
      );
      let replaced = false;
      let out = text.replace(amountRe, (full, preAmt, unlockLead, postAmt) => {
        const rawAmt = preAmt || postAmt || "";
        const parsed = parseTokenAmount(rawAmt.replace(/^~/, "").replace(new RegExp(sym, "i"), "").trim());
        if (parsed && Math.abs(parsed - unlock.amount_tokens!) / unlock.amount_tokens! > 0.1) {
          replaced = true;
          const verifiedSnippet = `~${Math.round(unlock.amount_tokens! / 1e6)}M ${sym} (${unlock.citation})`;
          return preAmt ? `${verifiedSnippet} ` : `${unlockLead}${verifiedSnippet}`;
        }
        return full;
      });
      // Ensure named source is cited if narrative mentions unlock without citing a source
      const citesSource = unlock.sources.some((s) =>
        out.toLowerCase().includes(s.source.toLowerCase()),
      );
      if (!citesSource) {
        out = `${out.trim()} [Unlock verified: ${unlock.summary}]`;
      } else if (replaced && unlock.disagreement_flagged && unlock.disagreement_note) {
        out = `${out.trim()} [${unlock.disagreement_note}]`;
      }
      return out;
    };

    if (typeof next.reasoning === "string") next.reasoning = fixUnlockText(next.reasoning);
    if (typeof next.news_context === "string") next.news_context = fixUnlockText(next.news_context);
  } else if (mentionsUnlock) {
    const flag = "Token unlock claim unverified (no named source confirmed)";
    if (!warnings.includes(flag)) warnings.push(flag);
    if (typeof next.reasoning === "string" && hasUnlockMention(next.reasoning) && !/\bunverified\b/i.test(next.reasoning)) {
      next.reasoning = `${next.reasoning.trim()} [unlock claim unverified]`;
    }
    if (typeof next.news_context === "string" && hasUnlockMention(next.news_context) && !/\bunverified\b/i.test(next.news_context)) {
      next.news_context = `${next.news_context.trim()} [unlock claim unverified]`;
    }
  }

  return next;
}
