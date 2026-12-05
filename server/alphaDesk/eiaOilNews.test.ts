import test from "node:test";
import assert from "node:assert/strict";
import { parseEiaOilNews } from "./eiaOilNews";
const now=Date.UTC(2026,10,26);
const item=(title:string,url:string,date="Wed, 25 Nov 2026 09:00:00 EST")=>
  `<item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate><description>Official energy facts &amp; estimates.</description></item>`;
const wrap=(items:string)=>`<rss><channel><title>Today in Energy</title>${items}</channel></rss>`;
test("public EIA oil news retains source/date and deduplicates canonical article IDs",()=>{
  const url="https://www.eia.gov/todayinenergy/detail.php?id=123";
  const rows=parseEiaOilNews(wrap(item("Crude oil production",url)+item("Crude oil production",url+"&amp;utm_source=rss")
    +item("Electricity transmission","https://www.eia.gov/todayinenergy/detail.php?id=456")),now);
  assert.equal(rows.length,1);
  assert.equal(rows[0].source,"U.S. EIA Today in Energy");
  assert.equal(rows[0].publishedAt,"2026-11-25T14:00:00.000Z");
  assert.equal(rows[0].summary,"Official energy facts & estimates.");
});
test("news metadata does not invent stories for future/invalid dates or untrusted hosts",()=>{
  const rows=parseEiaOilNews(wrap(item("Crude oil","https://example.com/")+item("Oil outlook","https://www.eia.gov/","not a date")
    +item("Oil demand","https://www.eia.gov/","Wed, 25 Nov 2030 09:00:00 EST")
    +item("Oil data","https://www.eia.gov/todayinenergy/detail.php?id=")),now);
  assert.deepEqual(rows,[]);
  assert.throws(()=>parseEiaOilNews('<!DOCTYPE x><rss/>',now),/Unverified/);
});
