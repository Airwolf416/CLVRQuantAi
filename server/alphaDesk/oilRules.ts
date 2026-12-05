export type OilConfirmation = ReturnType<typeof wtiFundamentalConfirmation>;
export function wtiFundamentalConfirmation(direction: string | null, balanceMbd: number | null, momentumClass: string | null) {
  const unavailable = !direction || balanceMbd == null || !Number.isFinite(balanceMbd)
    || !momentumClass || momentumClass === "Unavailable";
  if (unavailable) return { label:"Data Unavailable", recommendation:"WAIT / MONITOR", reason:"A technical direction and verified balance/momentum are required. No neutral outlook is inferred." };
  const bullish=balanceMbd<0 && momentumClass.includes("TIGHTENING");
  const bearish=balanceMbd>0 && momentumClass.includes("LOOSENING");
  const long=direction.includes("LONG");
  const conflict=long?bearish:bullish;
  return {
    label:conflict?"CONFLICTING SIGNALS":long&&bullish?"BULLISH CONFIRMATION":!long&&bearish?"BEARISH CONFIRMATION":"MIXED FUNDAMENTALS",
    recommendation:conflict||(!bullish&&!bearish)?"WAIT / MONITOR":direction,
    reason:conflict?"Technical direction conflicts with the balance level and momentum. Original technical engine remains unchanged."
      :"Balance level and change are considered separately; agreement is context, not a calibrated increase in win probability.",
  };
}

export function fundamentalOutlook(global:any, inventories:any, opec:any=null) {
  if(global?.status!=="available"||global?.stale||!Number.isFinite(global?.current?.balanceMbd)||global?.momentum?.score==null) {
    return {status:"unavailable",signal:"Data Unavailable",condition:global?.condition||"Unavailable",
      directionOfChange:global?.momentum?.classification||"Unavailable",
      factors:["Verified compatible monthly balance and sufficient momentum history are required; inventories alone cannot establish a global outlook."]};
  }
  const balance=global.current.balanceMbd;
  const momentum=global.momentum.currentMbd;
  // Strong outlook requires agreement, not a tightening surplus or loosening deficit.
  const bullish=balance < -global.conditionToleranceMbd && momentum<0;
  const bearish=balance > global.conditionToleranceMbd && momentum>0;
  const factors=[`Current condition: ${global.condition}. Direction of change: ${global.momentum.classification}.`];
  const inventorySupport=inventories?.status==="available"&&!inventories.stale&&Number.isFinite(inventories?.weeklyChange)
    ?Math.sign(-inventories.weeklyChange):null;
  if(inventorySupport!=null) factors.push(`Separate weekly EIA inventory evidence: ${inventories.weeklyChange<0?"draw":inventories.weeklyChange>0?"build":"unchanged"}. Never added to global balance.`);
  if(opec?.status==="available"&&!opec.stale) factors.push(`EIA historical OPEC crude estimate: ${opec.currentMbd} mb/d at ${opec.period}; ${opec.classification}. Already included in world supply; not an independent extra contribution.`);
  else factors.push("OPEC production unavailable/stale; not double-counted as extra supply.");
  return {
    status:"available",
    signal:bullish?"BULLISH":bearish?"BEARISH":"NEUTRAL",
    condition:global.condition,directionOfChange:global.momentum.classification,factors,
    rules:"Bullish = verified deficit AND tightening; bearish = verified surplus AND loosening; mixed level/direction = neutral composite, not neutral component evidence. Strong classifications withheld without OPEC/supply/demand-growth confirmation.",
  };
}

export type OilAlert = {id:string;type:string;observation:string;message:string;magnitude:number|null;unit:string|null};
export const OIL_ALERT_DEFAULTS={minimumInventoryChangeThousandBarrels:1000,minimumBalanceChangeMbd:0.2,minimumOpecChangeMbd:0.1};

/** Event IDs include source-period identity, never the fetch/generation time. */
export function oilAlertCandidates(data:any,config=OIL_ALERT_DEFAULTS):OilAlert[] {
  const alerts:OilAlert[]=[];
  const add=(type:string,observation:string,message:string,magnitude:number|null=null,unit:string|null=null)=>
    alerts.push({id:`oil:${type}:${observation}`,type,observation,message,magnitude,unit});
  const g=data?.publicEiaGlobalOil;
  if(g?.status==="available"&&!g.stale){
    const c=g.current,m=g.momentum;
    if(c.balanceMbd<0&&g.balanceChangeMbd< -config.minimumBalanceChangeMbd)add("deficit-widening",c.period,"Global deficit widened.",Math.abs(g.balanceChangeMbd),"mb/d");
    if(c.balanceMbd>0&&g.balanceChangeMbd>config.minimumBalanceChangeMbd)add("surplus-increasing",c.period,"Global surplus increased.",g.balanceChangeMbd,"mb/d");
    if(m?.currentMbd*m?.accelerationMbd>0&&Math.abs(m.accelerationMbd)>=config.minimumBalanceChangeMbd)add("momentum-accelerating",c.period,"Balance momentum accelerated in its current direction.",Math.abs(m.accelerationMbd),"mb/d");
    if(m?.reversalConfirmed)add("momentum-reversal",c.period,"Distribution-threshold confirmed a balance momentum reversal.");
  }
  const inv=data?.inventories;
  if(inv?.status==="available"&&!inv.stale&&Number.isFinite(inv.weeklyChange)&&Math.abs(inv.weeklyChange)>=config.minimumInventoryChangeThousandBarrels){
    add(inv.weeklyChange<0?"inventory-draw":"inventory-build",`EIA-WCESTUS1:${inv.lastObservationDate}`,
      `EIA crude ${inv.weeklyChange<0?"draw":"build"} of ${Math.abs(inv.weeklyChange)} thousand barrels.`,Math.abs(inv.weeklyChange),"thousand barrels");
  }
  const opec=data?.opecProduction;
  if(opec?.status==="available"&&!opec.stale&&Math.abs(opec.changeMbd)>=config.minimumOpecChangeMbd)add("opec-change",opec.period,"EIA OPEC crude production estimate changed.",Math.abs(opec.changeMbd),"mb/d");
  const confirmation=data?.fundamentalConfirmation;
  if(confirmation?.label?.includes("CONFIRMATION"))add("wti-alignment",`${g?.current?.period}:${data.wti?.signalUpdatedAt??data.wti?.updatedAt}`,confirmation.label);
  if(confirmation?.label==="CONFLICTING SIGNALS")add("wti-conflict",`${g?.current?.period}:${data.wti?.signalUpdatedAt??data.wti?.updatedAt}`,confirmation.label);
  if(data?.sourcePolicy?.bloombergRequired===false){
    if(g?.status!=="available")add("primary-oil-source-unavailable","EIA-STEO","Official EIA monthly oil data is temporarily unavailable; Bloomberg is not required.");
    else if(g.stale)add("primary-oil-source-stale",g.current?.period||"unknown-period","Last verified EIA release is stale; no current outlook is inferred.");
  } else if(data?.bloombergConnection?.status!=="connected")add("bloomberg-unavailable","not-configured","Bloomberg oil observations are unavailable; panels remain unknown.");
  else if(data.bloombergConnection.stale===true)add("bloomberg-stale",data.bloombergConnection.lastObservationDate||"unknown-observation","Bloomberg oil observations are stale; no current oil outlook is inferred.");
  return alerts.map(alert=>{
    const inventory=alert.type.startsWith("inventory-");
    const bloomberg=alert.type.startsWith("bloomberg-");
    const source=inventory?inv:alert.type==="opec-change"?opec:g;
    return {...alert,observationDate:bloomberg?"Connection unavailable/stale":inventory?inv.lastObservationDate:source?.current?.period||source?.period||null,
      retrievedAt:bloomberg?data.generatedAt??null:source?.retrievedAt??null,
      frequency:bloomberg?"Configuration/source-status check":inventory?"Weekly":"Monthly",
      source:bloomberg?"Application source-status check (not a market observation)":inventory?"EIA WCESTUS1":source?.source??null};
  });
}

/** Exact value/unit compatibility only; surprises are not inferred price impact. */
export function economicSurprise(actual:unknown,expected:unknown,priorSurprises:number[]=[]){
  const parse=(v:unknown)=>{
    const match=String(v??"").trim().replace("\u2212","-")
      .match(/^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|K|M|B)?$/i);
    if(!match)return null;
    const suffix=(match[2]||"").toUpperCase();
    const multiplier=suffix==="K"?1_000:suffix==="M"?1_000_000:suffix==="B"?1_000_000_000:1;
    return {value:Number(match[1].replaceAll(",",""))*multiplier,
      unit:suffix==="%"?"percentage points":suffix?"units":"source units"};
  };
  const a=parse(actual),e=parse(expected);
  if(!a||!e||a.unit!==e.unit)return {raw:null,unit:null,standardized:null,marketImpact:"Unavailable"};
  const history=priorSurprises.filter(Number.isFinite);
  const average=history.reduce((s,v)=>s+v,0)/history.length;
  const sd=history.length>=12?Math.sqrt(history.reduce((s,v)=>s+(v-average)**2,0)/(history.length-1)):null;
  return {raw:a.value-e.value,unit:a.unit,standardized:sd!=null&&sd>0?(a.value-e.value-average)/sd:null,marketImpact:"Not inferred from the surprise sign."};
}
