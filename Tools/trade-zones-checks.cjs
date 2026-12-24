const assert=require('node:assert/strict'),fs=require('node:fs'),Z=require('../wwwroot/js/trade-zones.js');
const date=i=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
assert.equal(Z.distancePercent(100,90,95),5,'Distance from price above zone uses nearest upper boundary / close');
assert.ok(Math.abs(Z.distancePercent(90,100,104)-1000/90)<1e-12,'Distance below zone uses nearest lower boundary / close');
for(const close of [100,102,104])assert.equal(Z.distancePercent(close,100,104),0,'Inside/on edge is zero, not distance to midpoint');
for(const close of [null,undefined,NaN,Infinity,0])assert.equal(Z.distancePercent(close,100,104),null,'Missing/zero price is unknown, never zero distance');
assert.equal(Z.distancePercent(100,104,100),null,'Invalid bounds do not fabricate proximity');
const bars=Array.from({length:30},(_,i)=>({date:date(i),open:100,high:i===20?105:101,low:99,close:100,volume:100}));
bars.push({date:date(30),open:100.2,high:100.5,low:99.5,close:99.8,volume:300},{date:date(31),open:100,high:110,low:100,close:104.5,volume:100});
const price={bars,latestClose:104.5},before=JSON.stringify(price),asOf=date(32);
const origin=(p=price,a=asOf)=>Z.detect(p,'D1',a).find(z=>z.kind==='origin'&&z.baseDate===date(30)&&z.type==='demand');
const wick=origin();assert.ok(wick,'No-BOS origins still exist');assert.equal(wick.bos.state,'no','Wick beyond swing is NOT BOS');assert.equal(wick.volume.state,'high');assert.equal(wick.session.state,'unknown');assert.equal(wick.lower,99.5);assert.equal(wick.upper,100.5);
assert.deepEqual(wick.kinds,['origin'],'Opposing source candle is an origin, not a wider base alternative');
assert.equal(Z.detect(price,'D1',asOf).filter(z=>z.lower===wick.lower&&z.upper===wick.upper&&z.confirmedAt===wick.confirmedAt&&z.type===wick.type).length,1);
assert.equal(wick.qualityPoints,1,'Selecting an origin does not add quality points');
assert.deepEqual(Z.deduplicate([wick,wick]),Z.deduplicate([wick]),'Idempotent merge');
const physical=wick.detections[0];
for(const change of [{timeframe:'W1'},{type:'supply'},{confirmedAt:date(34)},{upper:physical.upper+.00000001}])assert.equal(Z.deduplicate([physical,{...physical,...change,id:'other'}]).length,2,'Different timeframes/sides/confirmations/bounds stay distinct');
assert.deepEqual(Z.deduplicate([...wick.detections].reverse()),Z.deduplicate(wick.detections),'Input order cannot choose stronger evidence');
const close={...price,bars:bars.map((b,i)=>i===31?{...b,close:106}:b),latestClose:106};assert.equal(origin(close).bos.state,'yes','Close beyond swing qualifies');assert.equal(origin(close).bos.date,date(20));
const mirrored={bars:bars.map(b=>({...b,open:200-b.open,high:200-b.low,low:200-b.high,close:200-b.close})),latestClose:95.5};assert.ok(Z.detect(mirrored,'D1',asOf).some(z=>z.kind==='origin'&&z.type==='supply'&&z.baseDate===date(30)));
const renewed={bars:[...bars.slice(0,31),{date:date(31),open:100,high:101,low:99.6,close:100.1,volume:100},{date:date(32),open:100.4,high:101,low:99,close:99.8,volume:300},{date:date(33),open:100,high:111,low:100,close:110,volume:100}],latestClose:110};
const renewedZones=Z.detect(renewed,'D1',date(34)).filter(z=>z.type==='demand');
assert.ok(!renewedZones.some(z=>z.baseDate===date(30)),'An opposite candle inside an unconfirmed departure supersedes the old origin');
assert.ok(renewedZones.some(z=>z.baseDate===date(32)),'The last opposing candle is evaluated independently');
for(const type of ['demand','supply']){
 const check=(depth,when=date(32))=>Z.lifecycle([{date:when,open:type==='demand'?105:99,high:type==='supply'?100+depth:106,low:type==='demand'?104-depth:98,close:type==='demand'?105:99}],type,100,104,date(31));
 assert.equal(check(.9999).invalid,false,'Less than 25 percent remains valid');
 assert.equal(check(1).invalid,true,'Exactly 25 percent wick invalidates, regardless of close');
 assert.equal(check(2).invalid,true,'Deeper wick invalidates');
 assert.equal(check(4).maxPenetration,1,'Penetration capped at 100 percent');
 assert.equal(check(2,date(31)).invalid,false,'Confirmation candle is not a retest');
 assert.equal(check(2,date(30)).invalid,false,'Formation candle is not a retest');
 assert.equal(check(0).maxPenetration,0,'Edge touch alone has no depth');
}
assert.equal(Z.lifecycle([{date:date(32),low:103.2,high:105},{date:date(33),low:103.2,high:105}],'demand',100,104,date(31)).invalid,false,'Separate shallow retests are not added together');
const retest=depth=>({...price,bars:[...bars,{date:date(32),open:104,high:106,low:100.5-depth,close:105,volume:100}]});
assert.ok(origin(retest(.24999),date(33)),'Demand retest less than 25 percent');
assert.ok(!origin(retest(.25),date(33)),'Demand exact 25 percent wick with close outside zone');
assert.ok(!origin({...retest(.25),bars:[...retest(.25).bars,{date:date(33),open:105,high:110,low:104,close:109,volume:100}]},date(34)),'Later recovery never resurrects the zone');
const mirrorRetest={bars:retest(.25).bars.map(b=>({...b,open:200-b.open,high:200-b.low,low:200-b.high,close:200-b.close})),latestClose:95};
assert.ok(!Z.detect(mirrorRetest,'D1',date(33)).some(z=>z.baseDate===date(30)&&z.type==='supply'),'Supply mirrored exact 25 percent wick');
const noVol={...price,bars:bars.map(b=>({...b,volume:null}))};assert.equal(origin(noVol).volume.state,'unknown');assert.equal(origin(noVol).knownCriteria,1);assert.ok(origin(noVol));
const three=Z.volumeAt(bars,30,30,Z.settings({volumeWindow:3}));assert.equal(three.sample.length,3);assert.ok(Math.abs(three.ratio-5/3)<1e-12,'Average, not sum, of nearby source bars');assert.equal(three.sample.at(-1),date(30));
assert.deepEqual(origin({...price,bars:[...bars,{date:asOf,open:100,high:101,low:10,close:10,volume:1}]}),wick,'Current unfinished day excluded');
assert.ok(!origin({...price,bars:[...bars,{date:asOf,open:100,high:101,low:95,close:98,volume:1}]},date(33)),'Later close invalidates');
const gap={...price,bars:bars.map((b,i)=>i===31?{...b,date:date(45)}:b)};assert.ok(!origin(gap,date(46)),'Gap cannot manufacture impulse');
assert.equal(JSON.stringify(price),before,'Source OHLC is immutable');
assert.throws(()=>Z.settings({volumeWindow:4}),/Neplatný/);assert.throws(()=>Z.settings({bounds:'fake'}),/Neplatné/);
const parent={timeframe:'W1',type:'demand',lower:99,upper:102,baseDate:date(29),baseEnd:date(31),confirmedAt:date(35)};
assert.equal(Z.refine(parent,[wick]).length,1);assert.equal(Z.refine(parent,[{...wick,confirmedAt:date(36)}]).length,0);assert.equal(Z.refine(parent,[{...wick,upper:103}]).length,0);assert.equal(Z.refine({...parent,timeframe:'D1'},[wick]).length,0);
assert.equal(Z.context(wick,null,asOf).seasonal,'unknown');
const candidate={startDate:asOf,endDate:date(45),direction:'down',histories:{20:{seasonal:{count:20,rate:70,median:-1}}}};
assert.equal(Z.context(wick,{candidates:[candidate]},asOf).seasonal,'against','Context can oppose, never hides zone');
const weeks=[];for(let w=0;w<28;w++)for(let d=0;d<5;d++)weeks.push({date:new Date(Date.UTC(2025,0,6+7*w+d)).toISOString().slice(0,10),open:100,high:101,low:99,close:100,volume:100});
const weekly=Z.sourceBars({bars:weeks},'W1','2025-07-17');assert.ok(weekly.every(w=>w.date<'2025-07-14'));assert.equal(weekly[1].volume,500);
const partial=Z.sourceBars({bars:weeks.slice(2),weekly},'W1','2025-07-17');assert.equal(partial[0].volume,null,'Partial weekly coverage never fabricates volume');
const m=JSON.parse(fs.readFileSync('data/generated/site/data/manifest.json')),h=JSON.parse(fs.readFileSync('data/generated/site'+m.zonePrices.path));
const pristine=JSON.stringify(h),rows=Object.values(h.prices).filter(p=>p.status==='ready').flatMap(p=>['D1','W1'].flatMap(tf=>Z.detect(p,tf,h.asOf)));
for(const p of Object.values(h.prices).filter(p=>p.status==='ready'))for(const tf of ['D1','W1'])for(const options of [{},{bounds:'body-wick'},{volumeWindow:3}]){
 const found=Z.detect(p,tf,h.asOf,options),keys=found.map(z=>JSON.stringify([z.timeframe,z.type,z.lower,z.upper,z.confirmedAt]));assert.equal(new Set(keys).size,keys.length,'No duplicate physical zones for any instrument/timeframe/parameter variant');
}
// Reviewed screenshots stay on the exact provider candles they were captured from.
const reviewed=JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'fixtures/trade-zones-oanda-2026-10-24.json')));
const cad=Z.detect(reviewed.prices.CADJPY,'D1',reviewed.asOf).filter(z=>z.baseDate==='2025-12-04'&&z.confirmedAt==='2025-12-09'&&z.type==='demand');assert.equal(cad.length,0,'CADJPY screenshot zone already mitigated by a wick must be absent');
// The screenshot was captured after October 16. Future live candles may correctly
// invalidate this zone; they must not change the historical screenshot regression.
// Live-snapshot invariants above/below still exercise ALL current provider bars.
const screenshotAsOf='2026-10-17',screenshotBars=reviewed.prices.NZDCHF.bars.filter(b=>b.date<screenshotAsOf);
const screenshotNzd={...reviewed.prices.NZDCHF,weekly:undefined,bars:screenshotBars,latestClose:screenshotBars.at(-1).close};
const nzd=Z.detect(screenshotNzd,'D1',screenshotAsOf).filter(z=>z.type==='supply'&&z.confirmedAt==='2026-10-02');
assert.equal(nzd.length,1,'NZDCHF screenshot: only one zone for the September 30 origin');
assert.equal(nzd[0].baseDate,'2026-09-30');assert.equal(nzd[0].baseEnd,'2026-09-30');
assert.equal(nzd[0].lower,.47008);assert.equal(nzd[0].upper,.4718);assert.deepEqual(nzd[0].kinds,['origin']);
const mirroredNzd={...screenshotNzd,bars:screenshotBars.map(b=>({...b,open:1-b.open,high:1-b.low,low:1-b.high,close:1-b.close})),latestClose:1-screenshotNzd.latestClose};
const demandNzd=Z.detect(mirroredNzd,'D1',screenshotAsOf).filter(z=>z.type==='demand'&&z.confirmedAt==='2026-10-02');
assert.equal(demandNzd.length,1);assert.equal(demandNzd[0].baseDate,'2026-09-30');assert.equal(demandNzd[0].lower,1-.4718);assert.equal(demandNzd[0].upper,1-.47008);
const hitNzd={...screenshotNzd,bars:[...screenshotBars,{date:screenshotAsOf,open:.466,high:.47051,low:.465,close:.466,volume:100}],latestClose:.466};
const afterHit=Z.detect(hitNzd,'D1','2026-10-18');
assert.ok(!afterHit.some(z=>z.type==='supply'&&['2026-09-29','2026-09-30'].includes(z.baseDate)&&z.confirmedAt==='2026-10-02'),'A 25% hit of the selected candle never resurrects the wider base');
assert.ok(rows.some(z=>z.kind==='base'),'Continuation bases without opposing candles remain supported');
const cadLife=Z.lifecycle(reviewed.prices.CADJPY.bars,'demand',110.604,111.401,'2025-12-09');assert.equal(cadLife.invalid,true);assert.equal(cadLife.invalidatedAt,'2026-08-03','First invalidating wick in the screenshot is on August 3');
for(const r of rows)assert.ok(r.maxPenetration<.25,'Every returned D1/W1 zone survives the daily-wick threshold');
assert.ok(rows.length>0);assert.ok(rows.every(r=>r.lower<r.upper&&r.confirmedAt<h.asOf&&r.session.state==='unknown'));assert.equal(JSON.stringify(h),pristine);
console.log('PASS: zone-first origins/bases, optional close-only BOS, confirmed past pivots, source-volume averaging, missing data, no lookahead, W1 completeness, refinement containment and unchanged HTF snapshot. '+rows.length+' live-snapshot candidates.');
