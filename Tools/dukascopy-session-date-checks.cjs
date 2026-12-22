// The NY17 session closes before Prague midnight in both DST regimes; the collector must not fail in that window.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {overlay}=require('./dukascopy-zone-snapshot.cjs'),registry=require('./dukascopy-instruments.json');
const root=path.resolve('artifacts','session-date-checks-'+process.pid),H=3600,D=86400,quote={open:1,high:1.1,low:.9,close:1,volume:1,receiptId:'a'.repeat(64)};
function source(builtAt,mutate=()=>{}){
 const now=Date.parse(builtAt)/1000,offset=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(new Date(now*1000)));
 const utcHour=new Date(now*1000).getUTCHours(),close=17+(utcHour-offset+24)%24,rows=[];
 for(const key of [...registry.fx,...Object.keys(registry.cfd)]){
  const hour=registry.fx.includes(key)?close:0,end=Math.floor((now-60-hour*H)/D)*D+hour*H,h4=Math.floor((now-60)/14400)*14400;
  for(let i=100;i>0;i--)rows.push({key,interval:'D1',timestamp:end-i*D,...quote});
  for(let i=100;i>0;i--)rows.push({key,interval:'H4',timestamp:h4-i*14400,...quote});
 }
 const s={provider:'Dukascopy',priceSide:'BID',rule:'dukascopy-bid-ny17-h1-v1',builtAt,rows};mutate(s);return s;
}
let n=0;function run(s){
 const site=path.join(root,String(n++));fs.mkdirSync(path.join(site,'data/screener'),{recursive:true});
 fs.writeFileSync(path.join(site,'index.html'),'<script id="static-market-manifest" type="application/json">{}</script>');
 fs.writeFileSync(path.join(site,'data/screener/z.json'),JSON.stringify({prices:{},assets:[]}));
 fs.writeFileSync(path.join(site,'data/manifest.json'),JSON.stringify({zonePrices:{path:'/data/screener/z.json'}}));
 const log=console.log;console.log=()=>{};try{overlay(site,s);}finally{console.log=log;}
 const m=JSON.parse(fs.readFileSync(path.join(site,'data/manifest.json')));return JSON.parse(fs.readFileSync(path.join(site,m.zonePrices.path)));
}
try{
 for(const [builtAt,asOf,fx]of [
  ['2026-10-14T21:30:00Z','2026-10-14','2026-10-13'], // summer: NY17 = 23:00 Prague, session withheld
  ['2026-10-14T22:30:00Z','2026-10-15','2026-10-14'], // after Prague midnight, session published
  ['2026-12-18T22:21:00Z','2026-12-18','2026-12-17'], // the failed winter run
  ['2026-12-18T23:21:00Z','2026-12-19','2026-12-18']]){
  const z=run(source(builtAt));assert.equal(z.asOf,asOf);assert.equal(z.prices.EURUSD.latestDate,fx,builtAt);
  assert.ok(Object.values(z.prices).filter(p=>p.status==='ready').every(p=>p.bars.every(b=>b.date<asOf)));
 }
 assert.throws(()=>run(source('2026-12-18T22:21:00Z',s=>{const last=s.rows.findLast(r=>r.key==='EURUSD'&&r.interval==='D1');s.rows.splice(s.rows.indexOf(last)+1,0,{...last,timestamp:last.timestamp+D});})));
 console.log('PASS NY17 session dates before/after Prague midnight, summer and winter; unclosed bars rejected');
}finally{fs.rmSync(root,{recursive:true,force:true});}
