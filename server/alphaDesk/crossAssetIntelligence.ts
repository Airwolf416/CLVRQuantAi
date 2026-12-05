import type { DailyBar } from "./calculations";

const mean = (values: number[]) => values.length ? values.reduce((s,v) => s+v,0)/values.length : null;
const sd = (values: number[]) => {
  const avg = mean(values);
  return avg == null || values.length < 2 ? null
    : Math.sqrt(values.reduce((s,v) => s+(v-avg)**2,0)/(values.length-1));
};
const finite = (v:unknown):v is number => typeof v === "number" && Number.isFinite(v);

export function priceMomentum(bars: DailyBar[]) {
  const valid = bars.filter(bar => finite(bar.t) && finite(bar.c) && bar.c > 0).sort((a,b) => a.t-b.t);
  const change = (n:number, end=valid.length-1) => end >= n
    ? (valid[end].c / valid[end-n].c - 1)*100 : null;
  const short = change(5), priorShort = change(5,valid.length-6);
  const current20=change(20);
  const baseline=valid.slice(20,-1).map((bar,i)=>(bar.c/valid[i].c-1)*100).slice(-120);
  const sorted=baseline.map(Math.abs).sort((a,b)=>a-b);
  const noise=sorted.length>=60?sorted[Math.max(0,Math.ceil(sorted.length*.2)-1)]:null;
  const normalized20SessionScore=current20!=null&&noise!=null
    ?Math.abs(current20)<=noise?0:Math.round(Math.sign(current20)*100*baseline.filter(v=>Math.abs(v)<=Math.abs(current20)).length/baseline.length):null;
  return {
    observedAt: valid.at(-1)?.t ?? null,
    short5SessionsPct: short, medium20SessionsPct: change(20), long60SessionsPct: change(60),
    acceleration5SessionsPct: short != null && priorShort != null ? short-priorShort : null,
    normalized20SessionScore,
    normalization:"Signed absolute-return percentile versus up to 120 PRIOR 20-session returns; ≥60 prior observations, 20th-percentile noise floor. Overlapping returns are descriptive, not independent backtest samples.",
    reversalConfirmed: short != null && priorShort != null && short*priorShort < 0
      && Math.abs(short) > (sd(valid.slice(-61).slice(1).map((bar,i) => (bar.c/valid.slice(-61)[i].c-1)*100)) ?? Infinity)*Math.sqrt(5),
    kind: "Price momentum; not fundamental, news, or volatility momentum.",
  };
}

export function volatilityContext(vixBars: DailyBar[]) {
  const bars = [...vixBars].filter(b => finite(b.c) && b.c>0).sort((a,b)=>a.t-b.t);
  const latest = bars.at(-1), previous = bars.at(-2);
  const history = bars.slice(-253,-1).map(b=>b.c);
  const percentile = latest && history.length>=20
    ? history.filter(value=>value<=latest.c).length/history.length*100 : null;
  const state = percentile == null ? "Unavailable" : percentile>=95 ? "EXTREME"
    : percentile>=80 ? "HIGH" : percentile>=60 ? "ELEVATED" : percentile<=20 ? "LOW" : "NORMAL";
  const movingAverage = (n:number) => bars.length>=n ? mean(bars.slice(-n).map(b=>b.c)) : null;
  return {
    value:latest?.c??null, observedAt:latest?.t??null, percentile, priorObservations:history.length,
    ma20:movingAverage(20), ma50:movingAverage(50), state,
    change:latest&&previous?latest.c-previous.c:null,
    momentum:priceMomentum(bars),
    methodology:"VIX close percentile versus up to 252 PRIOR daily closes; at least 20 required. LOW ≤20th, NORMAL 20–60th, ELEVATED ≥60th, HIGH ≥80th, EXTREME ≥95th. Risk context only, never a standalone SHORT trigger.",
  };
}

/** All intervals start/end at the same shared UTC daily close labels. */
export function alignedReturns(aBars:DailyBar[], bBars:DailyBar[]) {
  const map = (bars:DailyBar[]) => new Map(bars.filter(b=>finite(b.c)&&b.c>0&&finite(b.t))
    .map(b=>[new Date(b.t).toISOString().slice(0,10),b.c] as const));
  const a=map(aBars), b=map(bBars);
  const dates=[...a.keys()].filter(date=>b.has(date)).sort();
  return dates.slice(1).map((date,index)=>({
    date, a:a.get(date)!/a.get(dates[index])!-1, b:b.get(date)!/b.get(dates[index])!-1,
  }));
}

function pearson(rows:{a:number;b:number}[]) {
  const ma=mean(rows.map(r=>r.a)), mb=mean(rows.map(r=>r.b));
  if(ma==null||mb==null||rows.length<2)return null;
  const denominator=Math.sqrt(rows.reduce((s,r)=>s+(r.a-ma)**2,0)*rows.reduce((s,r)=>s+(r.b-mb)**2,0));
  return denominator>0?rows.reduce((s,r)=>s+(r.a-ma)*(r.b-mb),0)/denominator:null;
}

export function relationshipDiagnostics(left:string,right:string,aBars:DailyBar[],bBars:DailyBar[]) {
  const rows=alignedReturns(aBars,bBars);
  const windows=Object.fromEntries([20,60,120].map(n=>[n,rows.length>=n?pearson(rows.slice(-n)):null]));
  const baseline=rows.slice(-121,-1);
  const last=rows.at(-1);
  const historicalCorrelation=baseline.length===120?pearson(baseline):null;
  const ma=mean(baseline.map(r=>r.a)), mb=mean(baseline.map(r=>r.b));
  const variance=ma==null?0:baseline.reduce((s,r)=>s+(r.a-ma)**2,0);
  const beta=ma!=null&&mb!=null&&variance>0
    ?baseline.reduce((s,r)=>s+(r.a-ma)*(r.b-mb),0)/variance:null;
  const residuals=beta!=null&&ma!=null&&mb!=null?baseline.map(r=>r.b-(mb+beta*(r.a-ma))):[];
  const deviation=sd(residuals);
  const residual=last&&beta!=null&&ma!=null&&mb!=null?last.b-(mb+beta*(last.a-ma)):null;
  const z=deviation!=null&&deviation>0&&residual!=null?residual/deviation:null;
  const strength=z!=null&&residuals.length===120
    ?Math.round(residuals.filter(r=>Math.abs(r)<=Math.abs(residual!)).length/residuals.length*100):null;
  let persistence=0;
  if(deviation!=null&&deviation>0&&beta!=null&&ma!=null&&mb!=null) {
    for(const row of [...rows].slice(-10).reverse()){
      if(Math.abs((row.b-(mb+beta*(row.a-ma)))/deviation)<2)break;
      persistence++;
    }
  }
  const corr20=windows[20], corr120=windows[120];
  const unstable=corr20!=null&&corr120!=null&&Math.abs(corr20-corr120)>=0.3;
  const c=corr60(windows);
  const state=c==null?"UNAVAILABLE":unstable?"UNSTABLE":Math.abs(c)>=0.7?c>0?"STRONG POSITIVE":"STRONG NEGATIVE"
    :Math.abs(c)>=0.4?c>0?"MODERATE POSITIVE":"MODERATE NEGATIVE":"WEAK";
  return {
    left,right,windows,state,alignedIntervals:rows.length,observedDate:last?.date??null,
    historicalCorrelation,currentCorrelation:corr20,
    correlationChange:corr20!=null&&historicalCorrelation!=null?corr20-historicalCorrelation:null,
    standardizedMagnitude:z,strengthScore:strength,persistenceSessions:persistence,
    divergence:z==null?"Unavailable":Math.abs(z)<2?"None":persistence>=3&&unstable?"Persistent correlation breakdown":persistence>=2?"Significant":"Temporary disagreement",
    actualRelationship:last?{leftReturnPct:last.a*100,rightReturnPct:last.b*100}:null,
    expectedRightReturnPct:last&&beta!=null&&ma!=null&&mb!=null?(mb+beta*(last.a-ma))*100:null,
    methodology:"20/60/120 synchronized return intervals. Descriptive divergence compares the latest residual to a regression on the preceding 120 intervals; ≥2 residual standard deviations flags disagreement. Strength is the empirical absolute residual percentile, not reversal probability. Historical persistence is descriptive, not a point-in-time backtest. No causality or trade reversal inferred.",
    possibleExplanations:["Opposing macro factors, positioning or changing expectations may explain a discrepancy; no cause is established by this calculation."],
  };
}
function corr60(windows:Record<number,number|null>){return windows[60];}

export function observedRegime(rows:any[]) {
  const by=Object.fromEntries(rows.map(r=>[r.symbol,r]));
  const above=(s:string)=>finite(by[s]?.price)&&finite(by[s]?.ma50)?by[s].price>by[s].ma50:null;
  const evidence:string[]=[];
  const dimensions:string[]=[];
  if(above("SPX")===true&&above("BTC")===true&&above("VIX")===false) {
    dimensions.push("RISK-ON");evidence.push("SPX and BTC above 50-session averages; VIX below its 50-session average.");
  } else if(above("SPX")===false&&above("VIX")===true) {
    dimensions.push("RISK-OFF");evidence.push("SPX below its 50-session average; VIX above its 50-session average.");
  }
  if(above("WTI")===true&&above("GOLD")===true&&above("US10Y")===true) {
    dimensions.push("INFLATIONARY");evidence.push("Oil, gold and nominal US10Y above their 50-session averages; an inflation-sensitive market pattern, not measured inflation.");
  }
  if(above("WTI")===false&&above("US10Y")===false) {
    dimensions.push("DISINFLATIONARY");evidence.push("Oil and nominal US10Y below their 50-session averages; not proof of falling inflation.");
  }
  return {dimensions:dimensions.length?dimensions:["MIXED / UNCERTAIN"],evidence,
    confidence:null,momentum:"Unavailable",
    limitations:"Descriptive price-pattern context only. US2Y, real yields, credit spreads and growth/earnings expectations are not supplied. No calibrated regime confidence or growth classification is asserted."};
}
