import { rGet,rSet } from "../services/redis";
import { decodeXml } from "./xlsxSourceReader";
import { readLimited } from "./eiaSteo";

export const EIA_NEWS_URL="https://www.eia.gov/rss/todayinenergy.xml";
const KEY="alpha-desk:eia-public-oil-news:v2",TTL=6*3600_000;
let memory:{at:number;data:any}|null=null;
let flight:Promise<any>|null=null,retryAfter=0;
const text=(value:string)=>decodeXml(value.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,"$1"))
  .replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();

export function parseEiaOilNews(xml:string,now=Date.now()){
  if(xml.length>1_000_000||/<!DOCTYPE|<!ENTITY/i.test(xml)||!/<title>Today in Energy<\/title>/.test(xml))
    throw new Error("Unverified EIA news feed");
  const articles=new Map<string,{id:string;title:string;url:string;publishedAt:string;summary:string;source:string}>();
  for(const item of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)){
    const field=(name:string)=>text(item[1].match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`))?.[1]||"");
    const title=field("title"),summary=field("description"),url=field("link"),published=Date.parse(field("pubDate"));
    if(!title||!Number.isFinite(published)||published>now||now-published>90*86_400_000
      ||!/\b(oil|crude|petroleum|opec|refiner(?:y|ies)|liquid fuels)\b/i.test(title))continue;
    let link:URL;try{link=new URL(url);}catch{continue;}
    if(link.protocol!=="https:"||link.hostname!=="www.eia.gov")continue;
    if(link.pathname.endsWith("/detail.php")&&!/^\d+$/.test(link.searchParams.get("id")||""))continue;
    const id=link.origin+link.pathname+(link.searchParams.has("id")?`?id=${link.searchParams.get("id")}`:"");
    const previous=articles.get(id);
    if(previous&&Date.parse(previous.publishedAt)>=published)continue;
    articles.set(id,{id,title:title.slice(0,350),url:link.href,publishedAt:new Date(published).toISOString(),
      summary:summary.slice(0,700),source:"U.S. EIA Today in Energy"});
  }
  return [...articles.values()].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,12);
}
export async function loadEiaOilNews(){
  const now=Date.now(),stored=memory||await rGet<{at:number;data:any}>(KEY);
  if(stored&&now-stored.at<TTL)return {...stored.data,retrievedAt:stored.at,stale:false};
  if(flight)return flight;
  const unavailable={status:"unavailable",source:"U.S. EIA Today in Energy",sourceUrl:EIA_NEWS_URL,
    articles:[],reason:"Official EIA oil-news feed is temporarily unavailable; no sentiment is inferred."};
  if(now<retryAfter)return stored?{...stored.data,retrievedAt:stored.at,stale:true}:unavailable;
  flight=(async()=>{
    try{
      const response=await fetch(EIA_NEWS_URL,{signal:AbortSignal.timeout(5000),headers:{"User-Agent":"CLVRQuant sourced market research"}});
      const bytes=await readLimited(response,1_000_000);
      const prefix=bytes.subarray(0,180).toString("ascii");
      const xml=new TextDecoder(/encoding=["']ISO-8859-1/i.test(prefix)?"windows-1252":"utf-8").decode(bytes);
      const articles=parseEiaOilNews(xml,now);
      const data={status:"available",source:"U.S. EIA Today in Energy",sourceUrl:EIA_NEWS_URL,articles,
        limitation:"Official oil-related energy publications only, not a comprehensive real-time newswire. These are attributed facts/headlines, not validated asset sentiment, trade signals or independently corroborated catalysts."};
      memory={at:Date.now(),data};await rSet(KEY,memory,7*24*3600);
      return {...data,retrievedAt:memory.at,stale:false};
    }catch{
      retryAfter=Date.now()+15*60_000;
      return stored?{...stored.data,retrievedAt:stored.at,stale:true,reason:"EIA news refresh failed; retained previous publications."}:unavailable;
    }finally{flight=null;}
  })();
  return flight;
}
