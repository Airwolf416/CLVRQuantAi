import { createHash } from "node:crypto";
import { rGet,rSet } from "../services/redis";
import { assetNewsSentiment,newsMomentum,newsPriceDivergence,type ClassifiedEvent } from "./newsIntelligence";

export type VerifiedNewsImpactBatch = {
  provider:string;approvedForAnalysis:true;retrievedAt:number;events:ClassifiedEvent[];
};
type Reader=()=>Promise<VerifiedNewsImpactBatch>;
let reader:Reader|null=null;
let flight:Promise<any>|null=null;
let cached:{at:number;data:any;symbols:string[]}|null=null;
let retryAfter=0;
const historyFallback=new Map<string,{signature:string;snapshots:{at:number;score:number}[]}>();

/** Only a trusted server-side provider adapter may register a reader. */
export function setVerifiedNewsImpactReader(value:Reader|null){reader=value;cached=null;retryAfter=0;}

export async function loadVerifiedNewsImpact(symbols:string[],now=Date.now()){
  const unavailable=(reason:string)=>({status:"unavailable",reason,liveProviderConnected:false,assets:{},
    availableCalculations:["Canonical-event deduplication","Asset-specific impact weights","Sentiment momentum","Matched-horizon news/price divergence"]});
  if(!reader)return unavailable("No approved, source-attributed asset-impact provider is connected. Existing general/crypto headlines are not silently converted into verified multi-asset price impact.");
  if(cached&&now-cached.at<15*60_000&&symbols.every(s=>cached!.symbols.includes(s)))return cached.data;
  if(now<retryAfter)return cached?{...cached.data,stale:true,reason:"Provider retry deferred; prior observations retained as stale, not current sentiment."}
    :unavailable("Approved impact-provider refresh is deferred after a failure; no sentiment is inferred.");
  if(flight)return flight;
  flight=(async()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const batch=await Promise.race([reader!(),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error("Impact-provider request budget exceeded")),5000);
      })]);
      if(batch.approvedForAnalysis!==true||!batch.provider||!Number.isFinite(batch.retrievedAt)
        ||batch.retrievedAt>now||now-batch.retrievedAt>24*3600_000||!Array.isArray(batch.events)||batch.events.length>1000){
        retryAfter=now+15*60_000;
        return unavailable("News provider permission, provenance or retrieval freshness could not be verified.");
      }
      const assets:Record<string,any>={};
      const providerId=createHash("sha256").update(batch.provider).digest("hex").slice(0,16);
      for(const symbol of [...new Set(symbols)]){
        const sentiment=assetNewsSentiment(batch.events,symbol,now);
        const relevant=batch.events.filter(e=>e?.impacts?.[symbol]);
        const canonicalReports=new Map(relevant.map(e=>[
          `${e.canonicalEventId}:${e.sourceId}`,
          {id:e.canonicalEventId,source:e.sourceId,impact:e.impacts[symbol],credibility:e.credibility,importance:e.importance},
        ]));
        const signature=createHash("sha256").update(JSON.stringify([...canonicalReports.values()]
          .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest("hex");
        const key=`alpha-desk:news-impact:history:v1:${providerId}:${symbol}`;
        const saved=historyFallback.get(key)||await rGet<{signature:string;snapshots:{at:number;score:number}[]}>(key)||{signature:"",snapshots:[]};
        // Duplicate snapshots never create news momentum. Only a changed,
        // verified underlying event-impact set appends a historical reading.
        const snapshots=saved.snapshots.filter(s=>now-s.at<=90*86_400_000).slice(-499);
        if(sentiment.score!=null&&saved.signature!==signature)snapshots.push({at:now,score:sentiment.score});
        const state={signature,snapshots};
        historyFallback.set(key,state);
        if(saved.signature!==signature)await rSet(key,state,90*24*3600);
        assets[symbol]={...sentiment,provider:batch.provider,retrievedAt:batch.retrievedAt,momentum:newsMomentum(snapshots),
          priceDivergence:newsPriceDivergence({publishedAt:now,expectedDirection:null,before:null,after:null,historicalMatchedHorizonReturns:[]})};
      }
      const data={status:"available",provider:batch.provider,retrievedAt:batch.retrievedAt,liveProviderConnected:true,assets,
        reason:"Verified asset-impact observations only. Matched-horizon price reactions remain unavailable unless supplied by a verified reaction adapter."};
      cached={at:now,data,symbols:[...symbols]};
      return data;
    }catch{
      retryAfter=now+15*60_000;
      return cached?{...cached.data,stale:true,reason:"Impact-provider refresh failed; prior observations retained as stale, not current sentiment."}
        :unavailable("Approved impact-provider refresh failed. Retry later; no neutral score is substituted.");
    }finally{if(timer)clearTimeout(timer);flight=null;}
  })();
  return flight;
}
