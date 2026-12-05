import { createHash } from "node:crypto";
import { rGet,rSet } from "../services/redis";
import { readNamedWorksheets } from "./xlsxSourceReader";

export const STEO_PAGE="https://www.eia.gov/outlooks/steo/data.php";
export const STEO_WORKBOOK="https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx";
export type SteoPoint={period:string;valueMbd:number};
const CACHE_KEY="alpha-desk:eia-steo:verified-monthly:v1";
const DAY=86_400_000;
let memory:{data:any;at:number}|null=null;
let flight:Promise<any>|null=null;
let retryAfter=0;
const MONTHS=["January","February","March","April","May","June","July","August","September","October","November","December"];

export function parseSteoWorkbook(buffer:Buffer,publicationDate:string,now=Date.now()){
  const sheets=readNamedWorksheets(buffer,["Dates","3atab"]);
  const dates=sheets.Dates,oil=sheets["3atab"];
  if(!/^\d{4}-\d{2}-\d{2}$/.test(publicationDate)||!Number.isFinite(Date.parse(publicationDate))
    ||Date.parse(publicationDate)>now)throw new Error("EIA publication date invalid");
  const month=Number(publicationDate.slice(5,7))-1;
  if(dates.get("D1")!==`${MONTHS[month]} ${publicationDate.slice(0,4)}`)throw new Error("EIA page/workbook release mismatch");
  if(!String(oil.get("B1")).includes("World Petroleum and Other Liquid Fuels Production, Consumption, and Inventories")
    ||!String(oil.get("B2")).includes("U.S. Energy Information Administration"))
    throw new Error("EIA Table3a definition changed");
  const productionUnitsVerified=/^Production \(million barrels per day\)/.test(String(oil.get("B5")));
  const consumptionUnitsVerified=/^Consumption \(million barrels per day\)/.test(String(oil.get("B18")));
  const last=String(dates.get("D7"));
  if(!/^\d{4}(0[1-9]|1[0-2])$/.test(last))throw new Error("EIA history/forecast boundary missing");
  const findRow=(code:string,label:RegExp)=>{
    const rows=[...oil].filter(([cell,value])=>/^A\d+$/.test(cell)&&value===code)
      .map(([cell])=>Number(cell.slice(1))).filter(row=>label.test(String(oil.get(`B${row}`))));
    if(!rows.length)return null;
    const row=rows[0];
    // Repeated world-total rows must agree; never select an unrelated total.
    for(const other of rows.slice(1))for(const [cell,value]of oil){
      if(cell.endsWith(String(row))&&/^[A-Z]+$/.test(cell.slice(0,-String(row).length))&&typeof value==="number"){
        const column=cell.replace(/\d+$/,"");
        if(oil.get(`${column}${other}`)!==value)throw new Error("EIA repeated series totals disagree");
      }
    }
    return row;
  };
  const safeRow=(code:string,label:RegExp)=>{try{return findRow(code,label);}catch{return null;}};
  const supplyRow=productionUnitsVerified?safeRow("papr_world",/^World total$/):null;
  const demandRow=consumptionUnitsVerified?safeRow("patc_world",/^World total$/):null;
  let opecRow=productionUnitsVerified?safeRow("copr_opec",/^Crude oil$/):null;
  if(opecRow!=null&&(oil.get(`A${opecRow-1}`)!=="papr_opec"
    ||!/^OPEC total\b/.test(String(oil.get(`B${opecRow-1}`)))))opecRow=null;
  const supply:SteoPoint[]=[],demand:SteoPoint[]=[],opec:SteoPoint[]=[];
  let excludedForecastMonths=0;
  for(const [cell,value]of dates){
    if(!/^[A-Z]+11$/.test(cell)||!Number.isInteger(value)||!Number.isFinite(value))continue;
    const raw=String(value);
    if(!/^\d{4}(0[1-9]|1[0-2])$/.test(raw))continue;
    const column=cell.replace(/\d+$/,""),period=`${raw.slice(0,4)}-${raw.slice(4)}`;
    const flag=dates.get(`${column}13`);
    if(flag!==0&&flag!==1)throw new Error("EIA history/forecast flag missing");
    if(flag===0||raw>last||period>=new Date(now).toISOString().slice(0,7)){excludedForecastMonths++;continue;}
    const valueAt=(row:number|null)=>row==null?null:oil.get(`${column}${row}`);
    const s=valueAt(supplyRow),d=valueAt(demandRow),o=valueAt(opecRow);
    if(typeof s==="number"&&Number.isFinite(s)&&s>0&&typeof d==="number"&&Number.isFinite(d)&&d>0){
      supply.push({period,valueMbd:s});demand.push({period,valueMbd:d});
    }
    if(typeof o==="number"&&Number.isFinite(o)&&o>0)opec.push({period,valueMbd:o});
  }
  if(supply.length<2&&opec.length<2)throw new Error("No compatible verified EIA monthly series");
  const signature=createHash("sha256").update(JSON.stringify([publicationDate,supply,demand,opec])).digest("hex");
  return {status:"available",supply,demand,opec,signature,publicationDate,
    lastHistoricalPeriod:`${last.slice(0,4)}-${last.slice(4)}`,excludedForecastMonths,
    source:"U.S. EIA Short-Term Energy Outlook, Table3a",sourceUrl:STEO_WORKBOOK,
    frequency:"Monthly",unit:"million barrels per day",observationKind:"EIA reported historical estimates (subject to revision)",
    methodology:"Same-release total petroleum and other liquid fuels production minus consumption, in mb/d. OPEC is crude oil only and already part of world supply. Source-flagged forecasts and current/future months are excluded; past estimates are not claimed as final actuals or point-in-time vintages."};
}

export async function readLimited(response:Response,limit:number){
  if(!response.ok||Number(response.headers.get("content-length"))>limit)throw new Error("EIA response unavailable/oversized");
  if(!response.body)throw new Error("Empty EIA response");
  const chunks:Uint8Array[]=[];const reader=response.body.getReader();let size=0;
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;
    if(size>limit)throw new Error("EIA response exceeds limit");chunks.push(part.value);}
  }finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks);
}
export async function loadSteoData(){
  const now=Date.now();
  let stored=memory;
  if(!stored||now-stored.at>=DAY){
    const remote=await rGet<{data:any;at:number}>(CACHE_KEY);
    if(remote&&(!stored||remote.at>stored.at))stored=remote;
  }
  const stale=(item:{data:any;at:number})=>({...item.data,retrievedAt:item.at,
    stale:now-Date.parse(item.data.publicationDate)>62*DAY});
  if(stored&&now-stored.at<DAY)return stale(stored);
  if(now<retryAfter)return stored?{...stale(stored),stale:true,refreshError:"EIA refresh deferred; prior verified release retained."}
    :{status:"unavailable",reason:"EIA public workbook refresh is temporarily unavailable.",sourceUrl:STEO_PAGE};
  if(flight)return flight;
  flight=(async()=>{
    try{
      const fetchSource=(url:string)=>fetch(url,{signal:AbortSignal.timeout(15_000),headers:{"User-Agent":"CLVRQuant sourced market research"}});
      const [page,workbook]=await Promise.all([
        fetchSource(STEO_PAGE).then(r=>readLimited(r,2_000_000)).then(b=>b.toString("utf8")),
        fetchSource(STEO_WORKBOOK).then(r=>readLimited(r,10_000_000)),
      ]);
      const text=page.replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/g," ").replace(/\s+/g," ");
      const release=text.match(/Release Date:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/)?.[1];
      if(!release)throw new Error("EIA official release date missing");
      const publicationDate=new Date(release+" 00:00:00 UTC").toISOString().slice(0,10);
      const data=parseSteoWorkbook(workbook,publicationDate,now);
      memory={data,at:Date.now()};
      await rSet(CACHE_KEY,memory,7*24*3600);
      return stale(memory);
    }catch{
      retryAfter=Date.now()+15*60_000;
      return stored?{...stale(stored),stale:true,refreshError:"EIA public workbook refresh failed; last verified release retained."}
        :{status:"unavailable",reason:"EIA public workbook could not be verified; no estimated substitute was invented.",sourceUrl:STEO_PAGE};
    }finally{flight=null;}
  })();
  return flight;
}
