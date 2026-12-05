import { inflateRawSync } from "node:zlib";

// A bounded, read-only subset of XLSX for the official EIA workbook.
// No formulas/macros/external links are evaluated and nothing is extracted to disk.
const MAX_XML = 8_000_000;
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c=n; for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1; return c>>>0;
});
function crc32(buffer:Buffer) {
  let crc=0xffffffff; for(const byte of buffer)crc=crcTable[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
export function workbookXmlReader(buffer:Buffer) {
  if(buffer.length>10_000_000||buffer.length<22)throw new Error("Invalid workbook size");
  let end=-1;
  for(let p=buffer.length-22;p>=Math.max(0,buffer.length-65557);p--){
    if(buffer.readUInt32LE(p)===0x06054b50&&p+22+buffer.readUInt16LE(p+20)===buffer.length){end=p;break;}
  }
  if(end<0)throw new Error("Workbook ZIP directory missing");
  if(buffer.readUInt16LE(end+4)||buffer.readUInt16LE(end+6))throw new Error("Multi-disk workbooks are unsupported");
  const count=buffer.readUInt16LE(end+10),directory=buffer.readUInt32LE(end+16);
  if(count>2000||directory>=end)throw new Error("Workbook ZIP directory invalid");
  const entries=new Map<string,{offset:number;compressed:number;size:number;method:number;crc:number}>();
  let cursor=directory,total=0;
  for(let i=0;i<count;i++){
    if(cursor+46>end||buffer.readUInt32LE(cursor)!==0x02014b50)throw new Error("Workbook entry invalid");
    const nameLength=buffer.readUInt16LE(cursor+28),extra=buffer.readUInt16LE(cursor+30),comment=buffer.readUInt16LE(cursor+32);
    if(cursor+46+nameLength+extra+comment>end)throw new Error("Workbook entry truncated");
    const name=buffer.subarray(cursor+46,cursor+46+nameLength).toString("utf8");
    const size=buffer.readUInt32LE(cursor+24);total+=size;
    if(size>MAX_XML||total>30_000_000||buffer.readUInt16LE(cursor+8)&1||entries.has(name))throw new Error("Unsafe workbook entry");
    entries.set(name,{size,compressed:buffer.readUInt32LE(cursor+20),offset:buffer.readUInt32LE(cursor+42),
      method:buffer.readUInt16LE(cursor+10),crc:buffer.readUInt32LE(cursor+16)});
    cursor+=46+nameLength+extra+comment;
  }
  return (path:string)=>{
    const entry=entries.get(path);
    if(!entry)throw new Error(`Required workbook part missing: ${path}`);
    const offset=entry.offset;
    if(offset+30>directory||buffer.readUInt32LE(offset)!==0x04034b50)throw new Error("Invalid local workbook entry");
    const start=offset+30+buffer.readUInt16LE(offset+26)+buffer.readUInt16LE(offset+28);
    if(start+entry.compressed>directory)throw new Error("Truncated workbook payload");
    const compressed=buffer.subarray(start,start+entry.compressed);
    const data=entry.method===0?compressed:entry.method===8?inflateRawSync(compressed,{maxOutputLength:MAX_XML}):null;
    if(!data||data.length!==entry.size||crc32(data)!==entry.crc)throw new Error("Workbook integrity check failed");
    const xml=data.toString("utf8");
    if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error("XML entities are not allowed");
    return xml;
  };
}
export function decodeXml(text:string){
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_,entity:string)=>{
    if(entity.startsWith("#")){
      const value=entity[1].toLowerCase()==="x"?parseInt(entity.slice(2),16):Number(entity.slice(1));
      if(value>0x10ffff||value>=0xd800&&value<=0xdfff)throw new Error("Invalid XML character");
      return String.fromCodePoint(value);
    }
    return ({amp:"&",lt:"<",gt:">",quot:'"',apos:"'"} as Record<string,string>)[entity.toLowerCase()];
  });
}
export function xmlAttributes(text:string):Record<string,string>{
  return Object.fromEntries([...text.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map(m=>[m[1],decodeXml(m[2])]));
}
export function worksheetCells(xml:string,strings:string[]) {
  const cells=new Map<string,string|number|null>();
  for(const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
    const attr=xmlAttributes(match[1]),body=match[2]||"",raw=body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1];
    if(!/^[A-Z]+\d+$/.test(attr.r||""))throw new Error("Workbook cell address invalid");
    let value:string|number|null=null;
    if(attr.t==="s"&&raw!=null){
      if(!/^\d+$/.test(raw)||strings[Number(raw)]==null)throw new Error("Invalid shared string");
      value=strings[Number(raw)];
    } else if(attr.t==="inlineStr"){
      value=[...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m=>decodeXml(m[1])).join("");
    } else if(attr.t==="str"&&raw!=null){
      value=decodeXml(raw); // Stored string result only; never evaluate <f>.
    } else if((!attr.t||attr.t==="n")&&raw?.trim()&&Number.isFinite(Number(raw))){
      value=Number(raw);
    }
    cells.set(attr.r,value);
  }
  return cells;
}
export function readNamedWorksheets(buffer:Buffer,names:string[]){
  const read=workbookXmlReader(buffer);
  const strings=[...read("xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)]
    .map(si=>[...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t=>decodeXml(t[1])).join(""));
  const sheets=[...read("xl/workbook.xml").matchAll(/<sheet\b([^>]*)\/>/g)].map(m=>xmlAttributes(m[1]));
  const relationships=[...read("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b([^>]*)\/>/g)].map(m=>xmlAttributes(m[1]));
  return Object.fromEntries(names.map(name=>{
    const sheet=sheets.find(s=>s.name===name),rel=relationships.find(r=>r.Id===sheet?.["r:id"]);
    if(!rel||rel.TargetMode==="External"||!/^worksheets\/sheet\d+\.xml$/.test(rel.Target))throw new Error(`Unverified worksheet: ${name}`);
    return [name,worksheetCells(read(`xl/${rel.Target}`),strings)];
  }));
}
