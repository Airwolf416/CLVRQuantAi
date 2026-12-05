import test from "node:test";
import assert from "node:assert/strict";
import { parseSteoWorkbook } from "./eiaSteo";
import { summarizeOpecEstimates,buildGlobalOilSummary } from "./oilIntelligence";
import { oilAlertCandidates } from "./oilRules";
import { worksheetCells,workbookXmlReader } from "./xlsxSourceReader";

// Synthetic workbook fixtures stay inside tests and never enter source caches.
function crc32(data:Buffer){
  let crc=0xffffffff;
  for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=crc&1?(crc>>>1)^0xedb88320:crc>>>1;}
  return (crc^0xffffffff)>>>0;
}
function zip(parts:Record<string,string>){
  const locals:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const [path,text]of Object.entries(parts)){
    const name=Buffer.from(path),data=Buffer.from(text),crc=crc32(data),local=Buffer.alloc(30),dir=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);
    local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
    dir.writeUInt32LE(0x02014b50);dir.writeUInt16LE(20,4);dir.writeUInt16LE(20,6);
    dir.writeUInt32LE(crc,16);dir.writeUInt32LE(data.length,20);dir.writeUInt32LE(data.length,24);
    dir.writeUInt16LE(name.length,28);dir.writeUInt32LE(offset,42);
    locals.push(local,name,data);central.push(dir,name);offset+=30+name.length+data.length;
  }
  const body=Buffer.concat(locals),directory=Buffer.concat(central),end=Buffer.alloc(22),count=Object.keys(parts).length;
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);
  end.writeUInt32LE(directory.length,12);end.writeUInt32LE(body.length,16);
  return Buffer.concat([body,directory,end]);
}
const stringCell=(r:string,text:string)=>`<c r="${r}" t="inlineStr"><is><t>${text}</t></is></c>`;
const numberCell=(r:string,value:number)=>`<c r="${r}"><v>${value}</v></c>`;
function fixture(options:{omitOpec?:boolean;badUnits?:boolean;allForecast?:boolean}={}){
  let dates=stringCell("D1","November 2026")+numberCell("D7",202604);
  let oil=stringCell("B1","Table 3a. World Petroleum and Other Liquid Fuels Production, Consumption, and Inventories")
    +'<c r="B2" t="str"><f>DO_NOT_EVALUATE()</f><v>U.S. Energy Information Administration</v></c>'
    +stringCell("B5",options.badUnits?"Production (thousand barrels per day)":"Production (million barrels per day)")
    +stringCell("B18","Consumption (million barrels per day)")
    +stringCell("A6","papr_world")+stringCell("B6","World total")
    +stringCell("A19","patc_world")+stringCell("B19","World total");
  if(!options.omitOpec)oil+=stringCell("A11","papr_opec")+stringCell("B11","OPEC total (b)")
    +stringCell("A12","copr_opec")+stringCell("B12","Crude oil");
  for(let i=0;i<18;i++){
    const col=String.fromCharCode(67+i),year=2025+Math.floor(i/12),month=i%12+1;
    dates+=numberCell(`${col}11`,year*100+month)+numberCell(`${col}13`,options.allForecast?0:i<16?1:0);
    oil+=numberCell(`${col}6`,100+i*.2)+numberCell(`${col}19`,99+i*.1);
    if(!options.omitOpec)oil+=numberCell(`${col}12`,25+i*.03);
  }
  return zip({
    "xl/sharedStrings.xml":"<sst/>",
    "xl/workbook.xml":'<workbook><sheets><sheet name="Dates" r:id="rId2"/><sheet name="3atab" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":'<Relationships><Relationship Id="rId1" Target="worksheets/sheet2.xml"/><Relationship Id="rId2" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":`<worksheet><sheetData><row>${dates}</row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml":`<worksheet><sheetData><row>${oil}</row></sheetData></worksheet>`,
  });
}
const NOW=Date.UTC(2026,10,26);
test("public EIA workbook normalizes no units implicitly and excludes source-flagged forecasts",()=>{
  const parsed=parseSteoWorkbook(fixture(),"2026-11-10",NOW);
  assert.equal(parsed.supply.length,16);
  assert.equal(parsed.supply.at(-1)!.period,"2026-04");
  assert.equal(parsed.excludedForecastMonths,2,"past months flagged forecast are excluded too");
  assert.equal(parsed.supply.at(-1)!.valueMbd,103);
  assert.equal(parsed.demand.at(-1)!.valueMbd,100.5);
  assert.match(parsed.observationKind,/estimates/);
  const global=buildGlobalOilSummary(parsed.supply,parsed.demand);
  assert.equal(global.current!.balanceMbd,2.5);
});
test("OPEC estimates are crude only, source-specific and not added to the world balance",()=>{
  const parsed=parseSteoWorkbook(fixture(),"2026-11-10",NOW),opec=summarizeOpecEstimates(parsed.opec);
  assert.equal(opec.currentMbd,25.45);
  assert.ok(Math.abs(opec.changeMbd!-.03)<1e-10);
  assert.match(opec.methodology!,/never added/);
  const missing=parseSteoWorkbook(fixture({omitOpec:true}),"2026-11-10",NOW);
  assert.equal(missing.supply.length,16,"an OPEC-only gap must not erase world supply/demand");
  assert.equal(summarizeOpecEstimates(missing.opec).status,"unavailable");
});
test("EIA contract/version, units and all-forecast releases fail closed",()=>{
  assert.throws(()=>parseSteoWorkbook(fixture(),"2026-10-10",NOW),/mismatch/);
  assert.throws(()=>parseSteoWorkbook(fixture({badUnits:true}),"2026-11-10",NOW),/No compatible/);
  assert.throws(()=>parseSteoWorkbook(fixture({allForecast:true}),"2026-11-10",NOW),/No compatible/);
  assert.throws(()=>parseSteoWorkbook(fixture(),"2026-11-10",Date.UTC(2026,10,1)),/publication/);
});
test("bounded XLSX reader rejects corruption and does not evaluate formulas or empty cells",()=>{
  const broken=Buffer.from(fixture());broken[30+Buffer.byteLength("xl/sharedStrings.xml")]^=1;
  assert.throws(()=>workbookXmlReader(broken)("xl/sharedStrings.xml"),/integrity/);
  assert.throws(()=>workbookXmlReader(Buffer.from("not a workbook")),/size/);
  const cells=worksheetCells('<row><c r="A1"/><c r="B1"><f>1/0</f></c><c r="C1" t="str"><f>IGNORE</f><v>Cached &amp; verified</v></c></row>',[]);
  assert.equal(cells.get("A1"),null);assert.equal(cells.get("B1"),null);
  assert.equal(cells.get("C1"),"Cached & verified");
});
test("approved public sources suppress irrelevant Bloomberg alerts and withhold stale OPEC notices",()=>{
  const base={sourcePolicy:{bloombergRequired:false},publicEiaGlobalOil:{status:"unavailable"},bloombergConnection:{status:"not_configured"}};
  const missing=oilAlertCandidates(base);
  assert.equal(missing.some(a=>a.type.includes("bloomberg")),false);
  assert.equal(missing.some(a=>a.type==="primary-oil-source-unavailable"),true);
  assert.equal(oilAlertCandidates({...base,opecProduction:{status:"available",stale:true,changeMbd:1,period:"2026-10"}}).some(a=>a.type==="opec-change"),false);
});
