/**
 * Provider-neutral event-impact calculations. The caller must supply
 * authorized, source-attributed, asset-specific classifier observations.
 * Generic headline polarity/vote counts are not valid substitutes.
 */
export type ClassifiedEvent = {
  eventId:string; canonicalEventId:string; sourceId:string; publishedAt:number;
  credibility:number; importance:number; headlineTone:"bullish"|"bearish"|"neutral";
  impacts:Record<string,{direction:-1|0|1;relevance:number;economicImpact:number}>;
};
const unit=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=1;
export function assetNewsSentiment(events:ClassifiedEvent[],asset:string,now=Date.now(),halfLifeHours=24) {
  if(!Number.isFinite(halfLifeHours)||halfLifeHours<=0)throw new Error("News recency half-life must be positive.");
  const groups=new Map<string,ClassifiedEvent[]>();
  for(const event of events){
    const impact=event?.impacts?.[asset];
    if(!event?.canonicalEventId||!event.sourceId||!event.eventId||!Number.isFinite(event.publishedAt)
      ||event.publishedAt>now||now-event.publishedAt>7*86_400_000
      ||!unit(event.credibility)||!unit(event.importance)||!impact
      ||![-1,0,1].includes(impact.direction)||!unit(impact.relevance)||!unit(impact.economicImpact))continue;
    const rows=groups.get(event.canonicalEventId)||[];
    // One source's repeated reports cannot inflate corroboration.
    const previous=rows.findIndex(row=>row.sourceId===event.sourceId);
    if(previous<0)rows.push(event);
    else if(rows[previous].publishedAt<event.publishedAt)rows[previous]=event;
    groups.set(event.canonicalEventId,rows);
  }
  const contributions=[...groups].map(([eventId,rows])=>{
    const uniqueSources=rows.length;
    const sourceWeights=rows.map(row=>{
      const impact=row.impacts[asset];
      const recency=Math.pow(.5,(now-row.publishedAt)/(halfLifeHours*3600_000));
      return {row,weight:impact.relevance*row.credibility*row.importance*impact.economicImpact*recency};
    });
    const baseWeight=sourceWeights.reduce((s,r)=>s+r.weight,0)/uniqueSources;
    const total=sourceWeights.reduce((s,r)=>s+r.weight,0);
    const direction=total>0?sourceWeights.reduce((s,r)=>s+r.row.impacts[asset].direction*r.weight,0)/total:0;
    const confirmation=Math.min(1.5,1+.15*(uniqueSources-1));
    return {eventId,independentSources:uniqueSources,weight:baseWeight*confirmation,direction,
      latestPublication:Math.max(...rows.map(row=>row.publishedAt)),
      distinction:"Headline tone is separate from the expected asset-specific price impact."};
  }).filter(row=>row.weight>0);
  const totalWeight=contributions.reduce((s,r)=>s+r.weight,0);
  const score=totalWeight?Math.max(-100,Math.min(100,100*contributions.reduce((s,r)=>s+r.direction*r.weight,0)/totalWeight)):null;
  return {asset,status:score==null?"unavailable":"available",score,
    label:score==null?"Unavailable":score>15?"BULLISH":score< -15?"BEARISH":"NEUTRAL",
    eventCount:contributions.length,contributions,observedAt:now,
    methodology:"One canonical event per catalyst, unique-source confirmation capped at 1.5×, 24h recency half-life. Weight=relevance×credibility×importance×expected-economic-impact×recency×confirmation. Weights and polarity bands are provisional; not a probability or live trade trigger."};
}

export function newsMomentum(snapshots:{at:number;score:number}[]) {
  const rows=[...new Map(snapshots.filter(r=>Number.isFinite(r.at)&&Number.isFinite(r.score)&&Math.abs(r.score)<=100)
    .sort((a,b)=>a.at-b.at).map(row=>[row.at,row])).values()];
  const current=rows.at(-1),previous=rows.at(-2);
  const history=rows.slice(1,-1).map((row,i)=>row.score-rows[i].score).sort((a,b)=>Math.abs(a)-Math.abs(b));
  const noise=history.length>=12?Math.abs(history[Math.max(0,Math.ceil(history.length*.2)-1)]):null;
  const delta=current&&previous?current.score-previous.score:null;
  const priorDelta=rows.length>=3?previous!.score-rows.at(-3)!.score:null;
  const reversal=delta!=null&&priorDelta!=null&&delta*priorDelta<0&&noise!=null&&Math.abs(delta)>noise;
  return {current:current?.score??null,previous:previous?.score??null,change:delta,
    acceleration:delta!=null&&priorDelta!=null?delta-priorDelta:null,
    classification:delta==null||noise==null?"Unavailable":Math.abs(delta)<=noise?"STABLE":reversal?"REVERSING":delta>0?"IMPROVING":"DETERIORATING",
    noiseThreshold:noise,methodology:"Historical 20th-percentile change noise floor, excluding current change; at least 12 prior changes required. Snapshot timestamps must reflect distinct underlying event sets, not repeat fetches."};
}

export function newsPriceDivergence(input:{
  publishedAt:number;expectedDirection:-1|0|1|null;
  before:{at:number;price:number}|null;after:{at:number;price:number}|null;
  historicalMatchedHorizonReturns:number[];
}){
  const valid=input.before&&input.after&&input.expectedDirection!=null&&[-1,0,1].includes(input.expectedDirection)
    &&[input.before.at,input.after.at,input.before.price,input.after.price,input.publishedAt].every(Number.isFinite)
    &&input.before.at<=input.publishedAt&&input.after.at>input.publishedAt
    &&input.before.price>0&&input.after.price>0;
  if(!valid)return {status:"unavailable",actualReturnPct:null,strength:null,classification:"Unavailable"};
  const reaction=input.after!.price/input.before!.price-1;
  const opposing=input.expectedDirection!*reaction<0;
  const history=input.historicalMatchedHorizonReturns.filter(Number.isFinite);
  const strength=opposing&&history.length>=20?100*history.filter(r=>Math.abs(r)<=Math.abs(reaction)).length/history.length:null;
  return {status:"available",actualReturnPct:reaction*100,strength,
    classification:!opposing?"No opposing reaction":strength==null?"Disagreement; insufficient history":strength>=80?"Significant":"Moderate",
    potentialExplanations:opposing?["Already priced in","Opposing macro factors","Position unwinding","Changing expectations"]:[],
    limitation:"Possible explanations are hypotheses, not established causes. No automatic reversal prediction. Before/after observations and historical reactions must share the same reaction horizon."};
}
