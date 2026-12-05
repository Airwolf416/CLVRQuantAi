import test from "node:test";
import assert from "node:assert/strict";
import { buildGlobalOilSummary, OIL_MOMENTUM_CONFIG, parseEiaInventoryHtml, summarizeEiaInventories, formatOilIntelligenceContext } from "./oilIntelligence";
import { calculateHolidayAdjustedAdvisory, getHolidayLiquidityState } from "./holidayLiquidity";
import { alignedReturns, priceMomentum, relationshipDiagnostics, volatilityContext } from "./crossAssetIntelligence";
import { economicSurprise, fundamentalOutlook, oilAlertCandidates, wtiFundamentalConfirmation } from "./oilRules";
import { readFileSync } from "node:fs";

test("inventory parser preserves dates/units, missing values are not zero, duplicates are removed",()=>{
  const html=`<table><tr><td>2026-Nov</td><td>11/06&nbsp;</td><td>414,417</td><td>11/13</td><td>417,797</td><td>11/20</td><td>NA</td><td>11/27</td><td></td></tr>
  <tr><td>2026-Nov</td><td>11/06</td><td>414,417</td></tr><tr><td>2026-Feb</td><td>02/30</td><td>100</td></tr></table>`;
  assert.deepEqual(parseEiaInventoryHtml(html),[
    {date:"2026-11-06",thousandBarrels:414417},{date:"2026-11-13",thousandBarrels:417797},
  ]);
});

test("inventory change math stays weekly and gaps do not masquerade as weekly changes",()=>{
  const rows=Array.from({length:15},(_,i)=>({
    date:new Date(Date.UTC(2026,0,2+i*7)).toISOString().slice(0,10),thousandBarrels:400000+i*1000,
  }));
  const summary=summarizeEiaInventories(rows);
  assert.equal(summary.weeklyChange,1000);
  assert.equal(summary.fourWeekChange,4000);
  assert.equal(summary.thirteenWeekChange,13000);
  assert.equal(summary.historical.length,15);
  assert.equal(summarizeEiaInventories(rows.filter((_,i)=>i!==13)).weeklyChange,null);
});

test("three monthly fixtures hand-check supply-demand, momentum and acceleration",()=>{
  // Test fixtures only: balance = 102−100=2, 101−100=1, 99−100=−1.
  // Momentum = 1−2=−1; −1−1=−2. Acceleration = −2−(−1)=−1.
  const supply=[102,101,99].map((v,i)=>({period:`2026-0${i+1}`,valueMbd:v}));
  const demand=supply.map(row=>({...row,valueMbd:100}));
  const result=buildGlobalOilSummary(supply,demand);
  assert.equal(result.status,"available");
  assert.deepEqual(result.history.map(row=>row.balanceMbd),[2,1,-1]);
  assert.deepEqual(result.history.map(row=>row.momentumMbd),[null,-1,-2]);
  assert.equal(result.history.at(-1)?.accelerationMbd,-1);
  assert.equal(result.momentum?.score,null,"insufficient history must not create a score");
});

test("monthly balance refuses missing-period momentum and does not align unrelated periods",()=>{
  const s=[{period:"2026-01",valueMbd:100},{period:"2026-03",valueMbd:101}];
  const d=s.map(row=>({...row,valueMbd:99}));
  const result=buildGlobalOilSummary(s,d);
  assert.equal(result.momentum?.currentMbd,null);
  assert.equal(result.momentum?.accelerationMbd,null);
  assert.equal(buildGlobalOilSummary(s,[{period:"2025-01",valueMbd:90}]).status,"unavailable");
});

test("momentum score stays bounded, noise is stable, and thresholds exclude current observation",()=>{
  const supply=Array.from({length:36},(_,i)=>({
    period:new Date(Date.UTC(2023,i,1)).toISOString().slice(0,7),
    valueMbd:100+Math.sin(i)*2,
  }));
  const demand=supply.map(row=>({...row,valueMbd:100}));
  const base=buildGlobalOilSummary(supply,demand);
  assert.ok(base.momentum?.score!=null);
  assert.ok(Math.abs(base.momentum!.score!)<=100);
  const bigger=supply.map((row,i)=>i===35?{...row,valueMbd:500}:row);
  const changed=buildGlobalOilSummary(bigger,demand);
  assert.equal(base.momentum?.noiseFloorMbd,changed.momentum?.noiseFloorMbd);
  assert.equal(base.momentum?.strongThresholdMbd,changed.momentum?.strongThresholdMbd);
  const flat=supply.map((row,i)=>i===35?{...row,valueMbd:supply[34].valueMbd}:row);
  const stable=buildGlobalOilSummary(flat,demand);
  assert.equal(stable.momentum?.classification,"STABLE");
  assert.equal(stable.momentum?.score,0);
  assert.equal(OIL_MOMENTUM_CONFIG.weights.magnitude+OIL_MOMENTUM_CONFIG.weights.acceleration+OIL_MOMENTUM_CONFIG.weights.persistence,1);
});

test("WTI agreement and conflict cases never mutate the original technical recommendation",()=>{
  const technical={direction:"LONG",entry:100,stop:95,tp1:110};
  const before={...technical};
  assert.equal(wtiFundamentalConfirmation(technical.direction,-1,"STRONG TIGHTENING").label,"BULLISH CONFIRMATION");
  const conflict=wtiFundamentalConfirmation(technical.direction,1,"STRONG LOOSENING");
  assert.equal(conflict.label,"CONFLICTING SIGNALS");
  assert.equal(conflict.recommendation,"WAIT / MONITOR");
  assert.deepEqual(technical,before);
  assert.equal(fundamentalOutlook({status:"unavailable"},{status:"available",weeklyChange:-1000}).status,"unavailable");
  assert.equal(fundamentalOutlook({status:"available",stale:true,current:{balanceMbd:-1},momentum:{score:80}},{status:"available",weeklyChange:-1000}).status,"unavailable");
});

test("US, UK and Canada official holiday examples distinguish closures and thin sessions",()=>{
  for(const venue of ["NYSE","TSX","LSE"] as const){
    assert.equal(getHolidayLiquidityState(venue,"2026-12-25").state,"HOLIDAY");
    assert.equal(getHolidayLiquidityState(venue,"2027-01-01").state,"HOLIDAY");
    assert.equal(getHolidayLiquidityState(venue,"2026-12-24").state,"THIN");
  }
  assert.equal(getHolidayLiquidityState("NYSE","2026-11-25").state,"THIN");
  assert.equal(getHolidayLiquidityState("NYSE","2026-11-28").state,"HOLIDAY");
  assert.equal(getHolidayLiquidityState("NYSE","2028-12-25").state,"UNAVAILABLE");
  assert.equal(getHolidayLiquidityState("NYSE","2026-02-30").state,"UNAVAILABLE");
  assert.equal(getHolidayLiquidityState("CME_ENERGY","2026-12-25").state,"HOLIDAY");
  assert.equal(getHolidayLiquidityState("CME_ENERGY","2026-12-24").state,"THIN");
});

test("thin-liquidity advisory tightens TP, widens stop, haircuts confidence and obeys TP1 R:R",()=>{
  for(const state of ["THIN","HOLIDAY"] as const){
    const adjusted=calculateHolidayAdjustedAdvisory({state,direction:"STRONG LONG",entry:100,stop:95,tp1:110,confidence:80});
    assert.equal(adjusted.tp1,108);
    assert.equal(adjusted.stop,94.5);
    assert.equal(adjusted.confidence,70);
    assert.equal(adjusted.recommendation,"LONG");
    const wait=calculateHolidayAdjustedAdvisory({state,direction:"STRONG SHORT",entry:100,stop:105,tp1:92.5,confidence:80});
    assert.equal(wait.recommendation,"WAIT / MONITOR");
    assert.equal(wait.stop,105.5);
  }
  const invalid=calculateHolidayAdjustedAdvisory({state:"THIN",direction:"LONG",entry:100,stop:105,tp1:110,confidence:80});
  assert.equal(invalid.recommendation,"WAIT / MONITOR");
});

const bars=(n:number,scale=1)=>Array.from({length:n},(_,i)=>({
  t:Date.UTC(2026,0,1+i),h:(100+i+Math.sin(i))*scale+1,l:(100+i+Math.sin(i))*scale-1,c:(100+i+Math.sin(i))*scale,
}));

test("relationships use actual synchronized observations, not fixed oil-CAD assumptions",()=>{
  const a=bars(150),b=bars(150,2);
  const relation=relationshipDiagnostics("WTI","USDCAD",a,b);
  assert.ok(relation.windows[20]!>0.99);
  assert.ok(relation.windows[60]!>0.99);
  assert.ok(relation.windows[120]!>0.99);
  assert.equal(relation.state,"STRONG POSITIVE");
  assert.equal(alignedReturns(a,b).length,149);
  assert.equal(relationshipDiagnostics("A","B",a.slice(-10),b.slice(-10)).windows[20],null);
  assert.equal(priceMomentum([]).short5SessionsPct,null);
  assert.equal(volatilityContext([]).state,"Unavailable");
});

test("economic surprises require matched numeric units and never imply market impact",()=>{
  assert.equal(economicSurprise("2.4%","2.1%").raw,0.2999999999999998);
  assert.equal(economicSurprise(null,"2.1%").raw,null);
  assert.equal(economicSurprise("100K","0.1M").raw,0);
  assert.equal(economicSurprise("100000","0.1M").raw,null,"untagged values cannot assume a scale");
  assert.equal(economicSurprise("2.4%","2.1%").unit,"percentage points");
  assert.equal(economicSurprise("2.4%","2.1%").standardized,null);
});

test("alerts have stable observation IDs and duplicate notifications can be suppressed",()=>{
  const input={
    inventories:{status:"available",lastObservationDate:"2026-11-13",weeklyChange:3380},
    bloombergConnection:{status:"not_configured"},
  };
  const first=oilAlertCandidates(input), second=oilAlertCandidates({...input,generatedAt:Date.now()});
  assert.deepEqual(first.map(a=>a.id),second.map(a=>a.id));
  const seen=new Set(first.map(a=>a.id));
  assert.equal(second.filter(a=>!seen.has(a.id)).length,0);
  assert.equal(first[0].type,"inventory-build");
  assert.equal(oilAlertCandidates(input,{minimumInventoryChangeThousandBarrels:5000,minimumBalanceChangeMbd:.2,minimumOpecChangeMbd:.1}).some(a=>a.type==="inventory-build"),false);
});

test("missing news/Bloomberg preserves source-honest AI context without writing fixtures to live caches",()=>{
  const text=formatOilIntelligenceContext({
    inventories:{status:"unavailable",reason:"No observations"},publicEiaGlobalOil:{status:"unavailable",reason:"No monthly feed"},
    bloombergConnection:{status:"not_configured"},crossAsset:[],wti:null,wtiLiquidity:null,
    crossAssetIntelligence:null,instrumentIntelligence:[],newsIntelligence:{status:"unavailable",reason:"No classified feed",assets:{}},
    historicalAnalysis:{status:"unavailable",reason:"No vintages"},
  } as any);
  assert.match(text,/No monthly feed/);
  assert.match(text,/Bloomberg is optional/);
  assert.match(text,/No classified feed/);
  assert.doesNotMatch(text,/score=0/);
});

test("additive integration preserves major trading/billing surfaces and attaches context to the existing brain",()=>{
  const routes=readFileSync("server/routes.ts","utf8");
  assert.match(routes,/app\.get\("\/api\/alpha-desk\/oil-intelligence"/);
  assert.match(readFileSync("server/lib/marketDecisionContext.ts","utf8"),/formatOilIntelligenceContext\(oil\.value\)/);
  const frontend=readFileSync("client/src/components/alphaDesk/OilIntelligence.jsx","utf8");
  assert.doesNotMatch(frontend,/Math\.random\(/);
  assert.match(frontend,/Data Unavailable/);
});
