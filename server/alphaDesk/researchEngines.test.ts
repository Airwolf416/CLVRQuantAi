import test from "node:test";
import assert from "node:assert/strict";
import { assetNewsSentiment, newsMomentum, newsPriceDivergence, type ClassifiedEvent } from "./newsIntelligence";
import { DECISION_WEIGHTS, evaluateDecisionFramework, provisionalBand, type DecisionFactor } from "./decisionFramework";
import { buildInstrumentIntelligence, instrumentLiquidity, relevantEconomicEvents } from "./instrumentIntelligence";
import { oilPriceLeadLag } from "./historicalAnalysis";
import { priceMomentum } from "./crossAssetIntelligence";
import { filterOilAlerts } from "../../client/src/components/alphaDesk/oilAlertFilters";
import { loadVerifiedNewsImpact } from "./newsImpactReader";

test("provisional directional bands and missing-factor handling never activate live signals",()=>{
  for(const [score,expected] of [[100,"STRONG LONG"],[60,"STRONG LONG"],[59,"LONG"],[25,"LONG"],[24,"WAIT / MONITOR"],[-24,"WAIT / MONITOR"],[-25,"SHORT"],[-59,"SHORT"],[-60,"STRONG SHORT"]] as const){
    assert.equal(provisionalBand(score),expected);
  }
  const evidence=Object.fromEntries(Object.keys(DECISION_WEIGHTS).map(f=>[f,{score:100,source:"Synthetic test fixture",observationAt:1}]));
  const risk={tp1RiskReward:2,liquidity:"NORMAL" as const,upcomingHighImpactEvent:false,signalConfidence:70};
  const result=evaluateDecisionFramework(evidence,risk);
  assert.equal(result.researchDirectionalScore,100);
  assert.equal(result.researchBand,"STRONG LONG");
  assert.equal(result.recommendation,"WAIT / MONITOR");
  assert.equal(result.liveActivation,false);
  const thin=evaluateDecisionFramework(evidence,{...risk,liquidity:"THIN"});
  assert.equal(thin.researchBand,"LONG");
  const incomplete=evaluateDecisionFramework({...evidence,news:{score:null,source:"Unavailable",observationAt:null}},risk);
  assert.equal(incomplete.researchDirectionalScore,null);
  assert.deepEqual(incomplete.missing,["news"]);
  assert.equal(incomplete.signalConfidence,70,"coverage must not replace independent signal confidence");
});

test("shared economic drivers do not count as multiple independent research confirmations",()=>{
  const evidence=Object.fromEntries((Object.keys(DECISION_WEIGHTS) as DecisionFactor[]).map(f=>[f,{
    score:100,source:"Test",observationAt:1,
    independenceGroup:["fundamental","crossAsset","momentum"].includes(f)?"oil-driver":f,
  }]));
  const result=evaluateDecisionFramework(evidence,{tp1RiskReward:2,liquidity:"NORMAL",upcomingHighImpactEvent:false,signalConfidence:null});
  assert.equal(result.researchDirectionalScore,75); // .20 maximum replaces .20+.15+.10.
  assert.equal(Math.round(result.contributions.reduce((sum,row)=>sum+(row.contribution??0),0)),result.researchDirectionalScore);
  assert.equal(result.independenceAdjustments.length,1);
});

const now=Date.UTC(2026,10,26,12);
function event(overrides:Partial<ClassifiedEvent>={}):ClassifiedEvent{
  return {
    eventId:"source-report-1",canonicalEventId:"central-bank-event",sourceId:"source-a",publishedAt:now-3600_000,
    credibility:.9,importance:.8,headlineTone:"bullish",
    impacts:{USD:{direction:1,relevance:1,economicImpact:.9},GOLD:{direction:-1,relevance:.9,economicImpact:.8}},
    ...overrides,
  };
}
test("the same catalyst has asset-specific impact, separate from headline tone",()=>{
  assert.equal(assetNewsSentiment([event()],"USD",now).label,"BULLISH");
  assert.equal(assetNewsSentiment([event()],"GOLD",now).label,"BEARISH");
  assert.equal(assetNewsSentiment([event()],"BTC",now).score,null);
  assert.equal(assetNewsSentiment([event({publishedAt:now+1})],"USD",now).score,null);
});

test("repeated headlines for one event do not multiply event counts or confirmation",()=>{
  const first=assetNewsSentiment([event()],"USD",now);
  const duplicate=assetNewsSentiment([event(),event({eventId:"rewritten-report"})],"USD",now);
  assert.deepEqual(duplicate,first);
  const corroborated=assetNewsSentiment([event(),event({eventId:"independent-report",sourceId:"source-b"})],"USD",now);
  assert.equal(corroborated.eventCount,1);
  assert.equal(corroborated.contributions[0].independentSources,2);
});

test("news momentum requires historical noise evidence, not one changed headline",()=>{
  assert.equal(newsMomentum([{at:1,score:10},{at:2,score:20}]).classification,"Unavailable");
  const snapshots=Array.from({length:20},(_,i)=>({at:i,score:i%2?5:10}));
  assert.equal(newsMomentum([...snapshots,{at:21,score:80}]).classification,"REVERSING");
});

test("news-price divergence uses verified before/after reaction and does not predict reversals",()=>{
  const result=newsPriceDivergence({publishedAt:100,expectedDirection:1,before:{at:99,price:100},after:{at:101,price:95},
    historicalMatchedHorizonReturns:Array(20).fill(.01)});
  assert.equal(result.classification,"Significant");
  assert.equal(result.strength,100);
  assert.ok(Math.abs(result.actualReturnPct!+5)<1e-10);
  assert.match(result.limitation!,/No automatic reversal/);
  assert.equal(newsPriceDivergence({publishedAt:100,expectedDirection:1,before:{at:101,price:100},after:{at:102,price:95},historicalMatchedHorizonReturns:[]}).status,"unavailable");
});

test("broad instrument summaries expose quote/history gaps without authorizing new scorers",()=>{
  const summaries=buildInstrumentIntelligence({assets:[{symbol:"WTI",price:90,livePriceStale:false,status:"WAIT SIGNAL"}],economicEvents:{events:[]}},now);
  for(const symbol of ["WTI","BTC","ETH","EURUSD","EURCAD","USDBRL","US2Y","NASDAQ","DOW","GOLD","SILVER"]){
    const summary=summaries.find(row=>row.symbol===symbol);
    assert.ok(summary,symbol);
    assert.equal(summary.framework.recommendation,"WAIT / MONITOR");
    assert.equal(summary.framework.liveActivation,false);
  }
  assert.equal(summaries.find(row=>row.symbol==="EURCAD")!.price,null);
  assert.equal(instrumentLiquidity("AAPL",Date.UTC(2026,11,24,12)).state,"THIN");
  assert.equal(instrumentLiquidity("BTC",Date.UTC(2026,11,25,12)).state,"NORMAL");
  assert.equal(instrumentLiquidity("EURUSD",now).state,"UNAVAILABLE");
});

test("economic event matching is asset/currency specific and retains unknown coverage",()=>{
  const events=[{country:"Canada",title:"CPI",scheduledAt:now},{country:"Japan",title:"BOJ decision",scheduledAt:now},
    {title:"EIA Crude inventories",scheduledAt:now}];
  assert.equal(relevantEconomicEvents("USDCAD",events).length,1);
  assert.equal(relevantEconomicEvents("USDJPY",events).length,1);
  assert.equal(relevantEconomicEvents("WTI",events).length,1);
  const usEvents=[{country:"United States",title:"CPI",scheduledAt:now}];
  assert.equal(relevantEconomicEvents("NASDAQ",usEvents).length,1);
  assert.equal(relevantEconomicEvents("SILVER",usEvents).length,1);
});

test("lead/lag refuses revised history without immutable release evidence",()=>{
  assert.equal(oilPriceLeadLag([
    {period:"2026-01",publishedAt:null,momentumMbd:1,vintageVerified:false},
  ],[]).status,"unavailable");
  const closes=Array.from({length:100},(_,i)=>({closedAt:i*86_400_000,close:100+i}));
  const observations=[10,35,60].map((day,i)=>({
    period:new Date(Date.UTC(1969,11+i,1)).toISOString().slice(0,7),publishedAt:day*86_400_000,momentumMbd:i-1,vintageVerified:true,
  }));
  const result=oilPriceLeadLag(observations,closes,20,101*86_400_000);
  assert.equal(result.sampleSize,3);
  assert.ok(result.rows.every(row=>row.startCloseAt>=row.publishedAt!));
  assert.ok(result.rows.every(row=>row.endCloseAt>row.startCloseAt));
  assert.match(result.limitation,/not causation/);
});

test("asset momentum normalization is based on historical observations and bounded",()=>{
  const bars=Array.from({length:200},(_,i)=>({t:i*86_400_000,c:100+i+Math.sin(i),h:102+i,l:98+i}));
  const momentum=priceMomentum(bars);
  assert.ok(momentum.normalized20SessionScore!=null&&Math.abs(momentum.normalized20SessionScore)<=100);
  assert.equal(priceMomentum(bars.slice(-30)).normalized20SessionScore,null);
});

test("the disconnected news reader stays unavailable without touching provider/caches",async()=>{
  const result=await loadVerifiedNewsImpact(["WTI","BTC"]);
  assert.equal(result.status,"unavailable");
  assert.equal(result.liveProviderConnected,false);
});

test("in-page notices dedupe source IDs and honor actual deficit/surplus threshold types",()=>{
  const thresholds={minimumInventoryChangeThousandBarrels:1000,minimumBalanceChangeMbd:.3,minimumOpecChangeMbd:.1};
  const notice={id:"oil:bloomberg-unavailable:not-configured",type:"bloomberg-unavailable",magnitude:null};
  assert.equal(filterOilAlerts([notice,notice],[],thresholds).length,1);
  assert.equal(filterOilAlerts([notice],[notice.id],thresholds).length,0);
  const balanceAlerts=[
    {id:"a",type:"deficit-widening",magnitude:.2},{id:"b",type:"surplus-increasing",magnitude:.25},
    {id:"c",type:"momentum-accelerating",magnitude:.4},
  ];
  assert.deepEqual(filterOilAlerts(balanceAlerts,[],thresholds).map(a=>a.id),["c"]);
});
