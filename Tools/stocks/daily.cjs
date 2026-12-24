// Daily stock strategies: ranking, waiting weekly zones and the forward-test ledger. Separate from the rest of the site.
//   --build    calculate into artifacts/stocks from data prepared by Tools/stock-strategy (fetch --current, fundamentals)
//   --publish  commit the ledger and replace the published result
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const L = require('./ledger.cjs');
const LEDGER = 'data/stocks/ledger.json', OUT = 'artifacts/stocks', TAG = 'stocks-data', RESULT = 'stocks-latest.json';
const day = date => Date.parse(date + 'T00:00:00Z'), iso = time => new Date(time).toISOString().slice(0, 10);

// An order counts only from a session that starts after it was stored.
function activeFrom(now) { const [date, time] = now.split('T'); return time < '13:00' ? date : iso(day(date) + 86400000); }
function buildOrders({ ticker, bars, zones, last, now, previous }) {
    const orders = [], end = L.at(bars, last);
    for (const zone of zones) {
        const start = L.at(bars, zone.confirmedAt) + 1, stop = zone.lower - L.SWING.stopAtr * zone.atr;
        if (end + 1 - start > L.SWING.zoneAge || !(stop > 0) || !((zone.upper - stop) / zone.upper > 0.005)) continue;
        let touched = false;
        for (let k = start; k <= end; k++) if (bars[k][3] <= zone.upper) { touched = true; break; }
        if (touched) continue;
        const id = [ticker, zone.baseDate, zone.confirmedAt].join(':'), old = previous.get(id);
        orders.push({ id, ticker, baseDate: zone.baseDate, confirmedAt: zone.confirmedAt, lower: L.round(zone.lower), upper: L.round(zone.upper), stop: L.round(stop), refDate: bars[end][0], refClose: bars[end][4],
            registeredAt: old?.registeredAt || now, activeFrom: old?.activeFrom || activeFrom(now) });
    }
    // Overlapping zones of one company are one opportunity: keep the first one the price would reach.
    const kept = [];
    for (const order of orders.sort((a, b) => b.upper - a.upper || a.lower - b.lower)) if (kept.every(k => order.upper < k.lower)) kept.push(order);
    return kept;
}
function zonesOf(bars, last, today) {
    const Z = require('../../wwwroot/js/trade-zones.js'), from = iso(day(last) - 4 * 365.25 * 86400000);
    // A week is complete on the next Monday; after a Friday close that is already certain.
    const friday = new Date(day(last)).getUTCDay() === 5, asOf = friday ? iso(Math.max(day(today), day(last) + 3 * 86400000)) : today;
    const part = bars.filter(b => b[0] >= from && b[0] <= last && b[2] >= Math.max(b[1], b[4]) && b[3] <= Math.min(b[1], b[4])).map(b => ({ date: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
    return part.length < 200 ? [] : Z.formations({ bars: part }, 'W1', asOf).filter(z => z.type === 'demand' && z.confirmedAt <= last);
}
const weekly = (bars, count = 170) => {
    const { weekly: make } = require('../../wwwroot/js/market-candles.js');
    return make(bars.slice(-count * 5).map(b => ({ date: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] })), '9999-12-31').map(b => [b.date, b.open, b.high, b.low, b.close].map((v, i) => i ? L.round(v) : v));
};

function build(now = new Date().toISOString()) {
    const D = require('../stock-strategy/data.cjs'), cache = new Map(), today = now.slice(0, 10);
    const prices = ticker => { if (!cache.has(ticker)) cache.set(ticker, D.prices(ticker)); return cache.get(ticker)?.bars || null; };
    const companies = D.read('companies.json'), allScores = D.read('scores.json'), quarter = Object.keys(allScores).at(-1), scores = allScores[quarter];
    const spy = prices('SPY'), last = spy.at(-1)[0];
    assert.ok(last < today && day(today) - day(last) <= 5 * 86400000, 'Stock prices are older than five days: ' + last);
    assert.ok(companies.length >= 480 && companies.length <= 520, 'Unexpected index size ' + companies.length);
    const current = companies.filter(c => prices(c.ticker)?.at(-1)[0] === last).length, scored = Object.values(scores).filter(r => Number.isFinite(r.company)).length;
    assert.ok(current / companies.length >= 0.95, `Only ${current} of ${companies.length} companies have the last session`);
    assert.ok(scored / companies.length >= 0.85, `Only ${scored} of ${companies.length} companies could be ranked`);

    const ledger = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER)) : L.empty();
    assert.equal(ledger.swing.version, L.SWING.version, 'New swing rules need a new ledger section');
    assert.equal(ledger.long.version, L.LONG.version, 'New long-term rules need a new ledger section');
    const universe = companies.map(c => c.ticker).filter(t => scores[t]?.company >= L.SWING.quality);
    const previous = new Map(ledger.swing.orders.map(o => [o.id, o])), before = new Map(ledger.swing.orders.map(o => [o.id, { ...o, universe: ledger.swing.universe }]));
    const orders = universe.flatMap(ticker => { const bars = prices(ticker); return bars?.at(-1)[0] === last ? buildOrders({ ticker, bars, zones: zonesOf(bars, last, today), last, now, previous }) : ledger.swing.orders.filter(o => o.ticker === ticker); })
        .sort((a, b) => a.ticker.localeCompare(b.ticker) || b.upper - a.upper);
    const swing = L.updateSwing({ ...ledger.swing, orders: [...before.values()] }, { prices, last, orders, now });
    swing.universe = universe;
    const long = L.updateLong(ledger.long, { prices, last, scores, quarter, now });
    const next = { ...ledger, revision: ledger.revision + 1, updatedAt: now, lastSession: last, swing, long };

    const info = new Map(companies.map(c => [c.ticker, c])), name = t => cache.get(t)?.name || t, close = t => prices(t)?.at(-1)[4] ?? null;
    const marketUp = L.above(spy, spy.length - 1), waiting = swing.orders.map(({ refClose, ...o }) => {
        const bars = prices(o.ticker), price = close(o.ticker);
        return { ...o, close: price, distance: L.round(price / o.upper - 1), target: L.round(o.upper + L.SWING.target * (o.upper - o.stop)), trend: L.above(bars, bars.length - 1) };
    }).sort((a, b) => a.distance - b.distance);
    const charts = {};
    for (const t of new Set([...waiting.slice(0, 60).map(o => o.ticker), ...swing.open.map(t => t.ticker), ...swing.closed.slice(-60).map(t => t.ticker)])) charts[t] = weekly(prices(t) || []);
    const curve = L.longCurve(long, prices, last), short = v => Number.isFinite(v) ? Number(v.toPrecision(4)) : null;
    const result = {
        schemaVersion: 1, builtAt: now, lastSession: last, quarter, sources: { prices: 'Yahoo Finance', fundamentals: 'SEC EDGAR', index: 'S&P 500' }, coverage: { companies: companies.length, priced: current, scored },
        market: { close: spy.at(-1)[4], average200: short(L.sma(spy, spy.length - 1)), above: marketUp }, rules: { swing: L.SWING, long: L.LONG },
        companies: Object.entries(scores).filter(([t]) => info.has(t)).map(([t, r]) => { const bars = prices(t); return { ticker: t, name: name(t), sector: info.get(t).sector, close: close(t), score: short(r.company), quality: short(r.quality), growth: short(r.growth), discount: short(r.discount), momentum: short(r.momentum), trend: bars ? L.above(bars, bars.length - 1) : null }; })
            .sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
        swing: { startedAt: swing.startedAt, waiting, open: swing.open.map(t => ({ ...t, close: close(t.ticker) })), closed: swing.closed },
        long: { startedAt: long.startedAt, periods: long.periods, value: curve.value, market: curve.market }, charts
    };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(OUT + '/ledger.json', JSON.stringify(next, null, 1) + '\n');
    fs.writeFileSync(OUT + '/' + RESULT, JSON.stringify(result));
    const summary = { lastSession: last, quarter, companies: companies.length, priced: current, scored, marketUp, waiting: waiting.length, open: swing.open.length, closed: swing.closed.length, holdings: long.periods.at(-1).holdings.length, kB: Math.round(fs.statSync(OUT + '/' + RESULT).size / 1024) };
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```json\n' + JSON.stringify(summary, null, 2) + '\n```\n');
    console.log(JSON.stringify(summary));
    return summary;
}
// Finished history may never change between two revisions.
function checkAppendOnly(old, next) {
    assert.equal(next.revision, old.revision + 1, 'Ledger revision conflict');
    assert.deepEqual(next.swing.closed.slice(0, old.swing.closed.length), old.swing.closed, 'Closed trades changed');
    const ids = new Set([...next.swing.open, ...next.swing.closed].map(t => t.id));
    for (const trade of old.swing.open) assert.ok(ids.has(trade.id), 'Open trade disappeared: ' + trade.id);
    old.long.periods.forEach((p, i) => { assert.deepEqual(next.long.periods[i].holdings, p.holdings, 'Long-term decision changed'); if (p.to) assert.deepEqual(next.long.periods[i], p, 'Finished period changed'); });
}
function publish() {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim(), gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
    const next = JSON.parse(fs.readFileSync(OUT + '/ledger.json')), result = JSON.parse(fs.readFileSync(OUT + '/' + RESULT));
    assert.equal(result.builtAt, next.updatedAt, 'Ledger and result come from different runs');
    if (fs.existsSync(LEDGER)) checkAppendOnly(JSON.parse(fs.readFileSync(LEDGER)), next);
    assert.ok(!git('diff', '--cached', '--name-only'), 'Refusing pre-existing staged edits');
    fs.mkdirSync('data/stocks', { recursive: true });
    fs.copyFileSync(OUT + '/ledger.json', LEDGER);
    git('config', 'user.name', 'seasonality-data-bot');
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
    git('add', LEDGER);
    git('commit', '-m', 'Stock strategies ledger ' + next.lastSession);
    // Other daily jobs may have pushed meanwhile; they never touch this file, so rebasing one commit is safe.
    try { git('push', 'origin', 'HEAD:master'); } catch { git('pull', '--rebase', 'origin', 'master'); git('push', 'origin', 'HEAD:master'); }
    try { gh('release', 'view', TAG, '--json', 'tagName'); }
    catch { gh('release', 'create', TAG, '--prerelease', '--title', 'Stock strategies data', '--notes', 'Latest verified result for the Akcie section. Replaced by every daily run; the ledger itself is in git.'); }
    gh('release', 'upload', TAG, OUT + '/' + RESULT, '--clobber');
    console.log(JSON.stringify({ published: true, commit: git('rev-parse', 'HEAD'), sha256: createHash('sha256').update(fs.readFileSync(OUT + '/' + RESULT)).digest('hex') }));
}
module.exports = { activeFrom, buildOrders, zonesOf, build, checkAppendOnly };
if (require.main === module) {
    if (process.argv[2] === '--build') build(); else if (process.argv[2] === '--publish') publish(); else throw Error('Expected --build or --publish');
}
