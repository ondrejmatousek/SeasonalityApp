// Look-ahead checks on real data: cutting off the future must not change any zone known before the cut.
const assert = require('node:assert/strict');
const { read, prices } = require('./data.cjs');
const Z = require('../../wwwroot/js/trade-zones.js');
const saved = read('zones.json');
const toBars = t => prices(t).bars.filter(b => b[0] >= '1999-01-01' && b[2] >= Math.max(b[1], b[4]) && b[3] <= Math.min(b[1], b[4])).map(b => ({ date: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
const key = z => [z.from ?? z.confirmedAt, z.lower, z.upper].join();
let compared = 0, missing = 0, extra = 0;
for (const ticker of ['AAPL', 'KO', 'WU', 'D', 'JPM', 'CAT']) for (const cut of ['2014-06-20', '2021-03-19']) {
    const from = (Number(cut.slice(0, 4)) - 4) + '-01-01', after = (Number(cut.slice(0, 4)) - 2) + '-01-01';
    const past = Z.formations({ bars: toBars(ticker).filter(b => b.date >= from && b.date <= cut) }, 'W1', cut).filter(z => z.type === 'demand' && z.confirmedAt >= after && z.confirmedAt < cut);
    const full = saved[ticker].filter(z => z.from >= after && z.from < cut);
    const a = new Set(past.map(key)), b = new Set(full.map(key));
    compared += b.size; missing += [...b].filter(k => !a.has(k)).length; extra += [...a].filter(k => !b.has(k)).length;
}
console.log(JSON.stringify({ compared, missing, extra }));
for (const t of read('swing-trades.json')) { assert.ok(saved[t.ticker].some(z => z.from < t.date && z.upper >= t.entry - 1e-9 && z.lower < t.entry), t.ticker + t.date); assert.ok(t.end >= t.date); }
assert.ok(compared > 20); assert.equal(missing, 0, 'A stored zone was not visible at that time'); assert.equal(extra, 0, 'A zone disappeared later');
console.log('PASS: zones are point-in-time and every trade used a zone confirmed earlier');
