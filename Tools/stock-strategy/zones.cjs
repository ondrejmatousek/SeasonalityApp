// Weekly demand zones for every stock, using the same detector as the app. formations() is point-in-time: no later bar can remove a zone.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const os = require('node:os');
const { ROOT, memberships, prices } = require('./data.cjs');
const zones = require('../../wwwroot/js/trade-zones.js');
if (isMainThread) {
    const tickers = [...memberships().keys()].filter(ticker => prices(ticker)), size = Math.max(1, Math.min(8, os.cpus().length - 2)), out = {};
    let left = size;
    for (let i = 0; i < size; i++) new Worker(__filename, { workerData: tickers.filter((_, n) => n % size === i) })
        .on('message', part => Object.assign(out, part)).on('error', error => { throw error; })
        .on('exit', () => { if (!--left) { fs.writeFileSync(ROOT + '/zones.json', JSON.stringify(out)); console.log(JSON.stringify({ stocks: Object.keys(out).length, zones: Object.values(out).reduce((n, z) => n + z.length, 0) })); } });
} else {
    const out = {};
    for (const ticker of workerData) {
        const bars = prices(ticker).bars.filter(b => b[0] >= '1999-01-01' && b[2] >= Math.max(b[1], b[4]) && b[3] <= Math.min(b[1], b[4]))
            .map(b => ({ date: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
        // Overlapping spans keep the detector fast; one extra year in front covers its 20-week lookback.
        const found = [['1999-01-01', '2009-01-01'], ['2009-01-01', '2018-01-01'], ['2018-01-01', '9999-12-31']].flatMap(([from, to]) => {
            const lead = from === '1999-01-01' ? from : (Number(from.slice(0, 4)) - 1) + '-01-01', tail = to === '9999-12-31' ? to : (Number(to.slice(0, 4)) + 1) + '-01-01';
            const part = bars.filter(b => b.date >= lead && b.date < tail);
            return part.length < 200 ? [] : zones.formations({ bars: part }, 'W1', '2026-12-24').filter(z => z.type === 'demand' && z.baseDate >= from && z.baseDate < to);
        });
        out[ticker] = found
            .map(z => ({ from: z.confirmedAt, lower: z.lower, upper: z.upper, atr: z.atr }));
    }
    parentPort.postMessage(out);
}
