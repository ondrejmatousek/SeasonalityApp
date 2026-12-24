// Shared loading for the stock strategy research. All dates are ISO strings; bars are [date,o,h,l,c,volume,adjclose].
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const ROOT = path.resolve(process.env.STOCK_DATA || 'artifacts/stock-strategy');
const read = file => JSON.parse(fs.readFileSync(path.join(ROOT, file)));

function memberships() {
    const map = new Map();
    for (const line of fs.readFileSync(ROOT + '/intervals.csv', 'utf8').trim().split(/\r?\n/).slice(1)) {
        const cells = line.split(','), end = cells.at(-1), start = cells.at(-2), ticker = cells[0];
        if (!map.has(ticker)) map.set(ticker, []);
        map.get(ticker).push([start, end || '9999-12-31']);
    }
    return map;
}
const isMember = (intervals, date) => intervals.some(([from, to]) => date >= from && date < to);
function prices(ticker) {
    const file = path.join(ROOT, 'prices', ticker + '.json');
    const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
    return data?.bars.length ? data : null;
}
function facts(ticker) {
    const file = path.join(ROOT, 'facts', ticker + '.json.gz');
    return fs.existsSync(file) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(file)))?.facts?.['us-gaap'] || null : null;
}
// Last index with date <= limit, or -1.
function indexAt(bars, limit) {
    let lo = 0, hi = bars.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (bars[mid][0] <= limit) lo = mid + 1; else hi = mid; }
    return lo - 1;
}
function stats(curve) {
    const years = (Date.parse(curve.at(-1)[0]) - Date.parse(curve[0][0])) / 31557600000;
    let peak = 0, drawdown = 0;
    for (const [, value] of curve) { peak = Math.max(peak, value); drawdown = Math.min(drawdown, value / peak - 1); }
    return { cagr: ((curve.at(-1)[1] / curve[0][1]) ** (1 / years) - 1) * 100, maxDrawdown: drawdown * 100 };
}
module.exports = { ROOT, read, memberships, isMember, prices, facts, indexAt, stats };
