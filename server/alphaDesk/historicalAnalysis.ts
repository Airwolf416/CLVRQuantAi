export type PublishedOilObservation = {
  period:string;publishedAt:number|null;momentumMbd:number|null;
  /** Immutable vintage, as known at publishedAt, not a later revised value. */
  vintageVerified:boolean;
};
export type VerifiedClosingPrice = {closedAt:number;close:number};

/** No release-time/vintage evidence => no look-ahead-prone lead/lag result. */
export function oilPriceLeadLag(
  observations:PublishedOilObservation[], prices:VerifiedClosingPrice[],
  horizonSessions=20,now=Date.now(),
){
  if(!Number.isInteger(horizonSessions)||horizonSessions<1)throw new Error("A positive trading-session horizon is required");
  const closes=[...prices].filter(p=>Number.isFinite(p.closedAt)&&p.closedAt<=now&&Number.isFinite(p.close)&&p.close>0)
    .sort((a,b)=>a.closedAt-b.closedAt);
  const eligible=observations.filter(o=>/^\d{4}-(0[1-9]|1[0-2])$/.test(o.period)
    &&o.vintageVerified&&o.publishedAt!=null&&Number.isFinite(o.publishedAt)
    &&o.publishedAt>=Date.UTC(Number(o.period.slice(0,4)),Number(o.period.slice(5,7)),1)
    &&o.publishedAt<=now&&o.momentumMbd!=null&&Number.isFinite(o.momentumMbd));
  const seen=new Set<string>();
  const rows=eligible.sort((a,b)=>a.publishedAt!-b.publishedAt!).filter(o=>{
    if(seen.has(o.period))return false;
    seen.add(o.period);return true;
  }).map(o=>{
      // Conservative entry at the first verified closing price after release.
      const start=closes.findIndex(p=>p.closedAt>=o.publishedAt!);
      if(start<0||start+horizonSessions>=closes.length)return null;
      const before=closes[start-horizonSessions],first=closes[start],after=closes[start+horizonSessions];
      return {period:o.period,publishedAt:o.publishedAt,momentumMbd:o.momentumMbd!,
        startCloseAt:first.closedAt,endCloseAt:after.closedAt,followingReturnPct:(after.close/first.close-1)*100,
        priorReturnPct:before?(first.close/before.close-1)*100:null};
    }).filter((r):r is NonNullable<typeof r>=>r!=null);
  const correlation=(points:{x:number;y:number}[])=>{
    if(points.length<3)return null;
    const mx=points.reduce((s,r)=>s+r.x,0)/points.length,my=points.reduce((s,r)=>s+r.y,0)/points.length;
    const denominator=Math.sqrt(points.reduce((s,r)=>s+(r.x-mx)**2,0)*points.reduce((s,r)=>s+(r.y-my)**2,0));
    return denominator?points.reduce((s,r)=>s+(r.x-mx)*(r.y-my),0)/denominator:null;
  };
  return {
    status:rows.length>=3?"available":"unavailable",
    reason:rows.length>=3?null:"At least three immutable release-time/vintage observations with complete matched closing-price horizons are required. Revised monthly history without publication evidence cannot establish lead/lag.",
    horizonSessions,sampleSize:rows.length,rows,
    followingCorrelation:correlation(rows.map(r=>({x:r.momentumMbd,y:r.followingReturnPct}))),
    priorCorrelation:correlation(rows.filter(r=>r.priorReturnPct!=null).map(r=>({x:r.momentumMbd,y:r.priorReturnPct!}))),
    limitation:"Descriptive association, not causation or proof of predictive trading edge. Subsequent/prior return windows can overlap; no statistical-significance or calibrated-probability claim. No live scorer activation.",
  };
}
