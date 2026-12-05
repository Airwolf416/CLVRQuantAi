import { BASKET_YAHOO_MAP, BASKET_COMMODITIES, BASKET_EQUITIES_US, CRYPTO_SYMS, EQUITY_SYMS, FOREX_BASE, METALS_BASE } from "../config/assets";
import { livePrices,hlData } from "../state";
import { evaluateDecisionFramework, type DecisionFactor, type FactorEvidence } from "./decisionFramework";
import { getHolidayLiquidityState } from "./holidayLiquidity";

const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
const crypto=new Set<string>([...CRYPTO_SYMS,"ZEC"]);
const equities=new Set<string>([...EQUITY_SYMS,...BASKET_EQUITIES_US]);
const requested=["WTI","GOLD","SILVER","US10Y","US2Y","VIX","DXY","SPX","NASDAQ","DOW","EURCAD","USDBRL"];
const aliases:Record<string,string>={XAU:"GOLD",XAG:"SILVER",XAUUSD:"GOLD"};
const canonical=(symbol:string)=>aliases[symbol]||symbol;

export function instrumentLiquidity(symbol:string,now=Date.now()) {
  if(crypto.has(symbol))return {state:"NORMAL" as const,venue:"Hyperliquid / crypto",date:new Date(now).toISOString().slice(0,10),
    holidayName:null,source:"Existing continuous crypto venue configuration",
    reason:"Primary crypto sessions are continuous, not cash-equity holiday closures. This is not proof of normal observed order-book liquidity."};
  const ticker=BASKET_YAHOO_MAP[symbol]||symbol;
  const venue=ticker.endsWith(".TO")?"TSX":ticker.endsWith(".L")?"LSE"
    :equities.has(symbol)||["SPX","NASDAQ","DOW","SPY","QQQ"].includes(symbol)?"NYSE":symbol==="WTI"?"CME_ENERGY":null;
  if(!venue)return {state:"UNAVAILABLE" as const,venue:null,date:null,holidayName:null,
    reason:"Primary-market/product-specific calendar is not verified. No equity-calendar shortcut is applied to FX, rates or other commodity contracts."};
  const timeZone=venue==="LSE"?"Europe/London":venue==="CME_ENERGY"?"America/Chicago":"America/Toronto";
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(now));
  const get=(key:string)=>parts.find(p=>p.type===key)!.value;
  return getHolidayLiquidityState(venue,`${get("year")}-${get("month")}-${get("day")}`);
}

function currencySet(symbol:string){
  const currencies=new Set(["USD","EUR","GBP","JPY","CAD","AUD","NZD","CHF","MXN","ZAR","TRY","SGD","BRL"]);
  if(symbol.length===6&&currencies.has(symbol.slice(0,3))&&currencies.has(symbol.slice(3)))return [symbol.slice(0,3),symbol.slice(3)];
  if(BASKET_YAHOO_MAP[symbol]?.endsWith(".TO"))return ["CAD","USD"];
  if(BASKET_YAHOO_MAP[symbol]?.endsWith(".L"))return ["GBP","USD"];
  if(crypto.has(symbol)||equities.has(symbol)||symbol in BASKET_COMMODITIES
    ||["WTI","GOLD","SILVER","SPX","NASDAQ","DOW","US10Y","US2Y","DXY"].includes(symbol))return ["USD"];
  return [];
}
const countryCurrency:Record<string,string>={
  USD:"USD",US:"USD","United States":"USD",USA:"USD",
  CAD:"CAD",CA:"CAD",Canada:"CAD",EUR:"EUR",EU:"EUR",Eurozone:"EUR","Euro Zone":"EUR",
  JPY:"JPY",JP:"JPY",Japan:"JPY",GBP:"GBP",GB:"GBP",UK:"GBP","United Kingdom":"GBP",
};
export function relevantEconomicEvents(symbol:string,events:any[]) {
  const currencies=currencySet(symbol);
  return events.filter(event=>{
    const title=String(event.title||event.event||event.name||"");
    const currency=countryCurrency[String(event.currency||event.country||"")];
    return currencies.includes(currency)||symbol==="WTI"&&/\b(EIA|OPEC|crude|oil)\b/i.test(title)
      ||event.symbol===symbol||Array.isArray(event.affectedAssets)&&event.affectedAssets.includes(symbol);
  }).map(event=>({...event,assetRelevanceReason:"Currency, explicit asset tag or oil-event name matched; relevance is context, not price-direction impact."}));
}

function priceTechnicalScore(row:any){
  if(!row||![row.price,row.ma50,row.ma200,row.rsi14].every(finite)||row.livePriceStale)return null;
  // Transparent research assumption, not a replacement for the active signal.
  const trend=(row.price>row.ma50?1:row.price<row.ma50?-1:0)*35
    +(row.ma50>row.ma200?1:row.ma50<row.ma200?-1:0)*35;
  const rsi=Math.max(-30,Math.min(30,(row.rsi14-50)*1.5));
  return Math.max(-100,Math.min(100,trend+rsi));
}

export function buildInstrumentIntelligence(oil:any,now=Date.now()) {
  const rows=[...(oil.assets||[])];
  const by=new Map<string,any>(rows.map(row=>[canonical(row.symbol),row]));
  const symbols=[...new Set([...rows.map(r=>r.symbol),...Object.keys(BASKET_YAHOO_MAP),...CRYPTO_SYMS,...EQUITY_SYMS,
    ...Object.keys(FOREX_BASE),...Object.keys(METALS_BASE),...requested].map(canonical))].sort();
  const relationships=oil.crossAssetIntelligence?.relationships||[];
  return symbols.map(symbol=>{
    const row=by.get(symbol);
    const live=livePrices[symbol]||livePrices[Object.keys(aliases).find(key=>aliases[key]===symbol)||symbol];
    const liveFresh=live&&finite(live.price)&&live.price>0&&finite(live.ts)&&now-live.ts>=0&&now-live.ts<=5*60_000;
    const hl=hlData[symbol];
    const hlFresh=hl&&finite(hl.perpPrice)&&hl.perpPrice>0&&finite(hl.ts)&&now-hl.ts>=0&&now-hl.ts<=5*60_000;
    const fallbackPrice=liveFresh?live.price:hlFresh?hl.perpPrice:null;
    const price=row?row.livePriceStale?null:row.price:fallbackPrice;
    const liquidity=instrumentLiquidity(symbol,now);
    const events=relevantEconomicEvents(symbol,oil.economicEvents?.events||[]);
    const associated=relationships.filter((r:any)=>r.left===symbol||r.right===symbol);
    const coverage=row?"Existing Alpha Desk daily technicals plus verified available research inputs."
      :price!=null?"Existing live quote only; technical/fundamental histories unavailable in this research adapter."
        :"Registered/requested research symbol; no verified current quote/history was supplied. This is not authorization to trade or score it.";
    const evidence:Partial<Record<DecisionFactor,FactorEvidence>>={};
    const tech=priceTechnicalScore(row);
    evidence.technical={score:tech,source:"Observed price / MA50 / MA200 / Wilder RSI research rule",observationAt:row?.updatedAt??null,independenceGroup:`${symbol}:price-structure`};
    const momentum=row?.priceMomentum;
    evidence.momentum={score:finite(momentum?.normalized20SessionScore)?momentum.normalized20SessionScore:null,
      source:"Signed empirical 20-session price-momentum percentile; descriptive overlapping windows",
      observationAt:momentum?.observedAt??null,independenceGroup:`${symbol}:price-structure`};
    if(symbol==="WTI"&&oil.fundamentalOutlook?.status==="available"){
      const label=oil.fundamentalOutlook.signal;
      const score=label==="BULLISH"?50:label==="BEARISH"?-50:label==="NEUTRAL"?0:null;
      evidence.fundamental={score,source:"Verified oil balance + momentum research rule",observationAt:Date.parse(`${oil.publicEiaGlobalOil.current.period}-01`),independenceGroup:"oil-fundamentals"};
    }
    const news=oil.newsIntelligence?.stale?null:oil.newsIntelligence?.assets?.[symbol];
    if(news?.status==="available"&&finite(news.score))evidence.news={
      score:news.score,source:news.provider||"Approved asset-impact provider",observationAt:news.observedAt,
      independenceGroup:symbol==="WTI"?"oil-fundamentals":`${symbol}:news-events`,
    };
    const framework=evaluateDecisionFramework(evidence,{
      tp1RiskReward:finite(row?.rrTargets?.[0])?row.rrTargets[0]:null,liquidity:liquidity.state,
      upcomingHighImpactEvent:events.some((e:any)=>/high/i.test(String(e.impact||e.importance||""))
        &&e.scheduledAt>now&&e.scheduledAt-now<=3*3600_000)?true:null,
      signalConfidence:finite(row?.signalConfidence)?row.signalConfidence:null,
    });
    const oilCad=relationships.find((r:any)=>r.left==="WTI"&&r.right==="USDCAD");
    return {
      ...(row||{}),symbol,price,
      status:row?.status||(price!=null?"QUOTE ONLY":"DATA UNAVAILABLE"),
      priceSource:row?.priceSource||(liveFresh?"Existing CLVR live price cache":hlFresh?"Existing Hyperliquid cache (normalized app units)":null),
      quoteObservedAt:liveFresh?live.ts:hlFresh?hl.ts:null,livePriceStale:row?.livePriceStale??!(liveFresh||hlFresh),
      coverage,liquidity,framework,
      technicalSignal:row?.direction==="LONG"?"Bullish":row?.direction==="SHORT"?"Bearish":"Unavailable",
      fundamentalSignal:symbol==="WTI"&&oil.fundamentalOutlook?.status==="available"?oil.fundamentalOutlook.signal:"Unavailable",
      crossAssetRelationships:associated,marketDivergence:associated.length?associated.map((r:any)=>({pair:`${r.left}/${r.right}`,classification:r.divergence,strength:r.strengthScore})):"Unavailable",
      newsSentiment:news?.label||"Unavailable",newsMomentum:news?.momentum?.classification||"Unavailable",
      newsDetails:news||null,
      economicEventRisk:{events,coverage:"Partial source-calendar coverage; an empty match is not proof of no event risk."},
      explanation:framework.blockers.join(" "),
      oilCadContext:symbol==="USDCAD"?{
        oilFundamentalSignal:oil.fundamentalOutlook?.signal||"Unavailable",
        oilMomentum:oil.publicEiaGlobalOil?.momentum?.classification||"Unavailable",
        wtiTechnicalSignal:oil.wti?.direction||"Unavailable",usdcadTechnicalSignal:row?.direction||"Unavailable",
        measuredRelationship:oilCad?.windows||null,
        confirmation:"Unavailable; correlation alone cannot prove directional oil-to-CAD fundamental confirmation.",
      }:null,
    };
  });
}
