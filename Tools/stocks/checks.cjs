const assert = require('node:assert/strict');
const L = require('./ledger.cjs');
const { activeFrom, buildOrders, checkAppendOnly } = require('./daily.cjs');
const { valid } = require('./host.cjs');
const DAY = 86400000, start = Date.UTC(2024, 0, 1), date = i => new Date(start + i * DAY).toISOString().slice(0, 10);
const bar = (i, o, h, l, c, adj = c) => [date(i), o, h, l, c, 1000, adj];
const rising = n => Array.from({ length: n }, (_, i) => bar(i, 100 + i * 0.1, 101 + i * 0.1, 99 + i * 0.1, 100.05 + i * 0.1));
const base = () => rising(260), spy = rising(400), quote = c => bar(0, c, c + 1, c - 1, c).slice(1);
const order = (bars, extra = {}) => ({ id: 'A:z:c', ticker: 'A', baseDate: 'z', confirmedAt: 'c', lower: 118, upper: 120, stop: 117, refDate: bars.at(-1)[0], refClose: bars.at(-1)[4], registeredAt: 'r', activeFrom: date(0), universe: ['A', 'B'], ...extra });
const series = tail => { const bars = base(); tail.forEach((t, k) => bars.push(bar(260 + k, ...t))); return bars; };
function run(bars, options = {}) {
    const known = bars.slice(0, 260), prices = t => t === 'SPY' ? options.spy || spy : t === 'A' ? bars : options.other || spy, state = { ...L.empty().swing, orders: [order(known, options.order)], open: options.open || [] };
    return L.updateSwing(state, { prices, last: bars.at(-1)[0], orders: [], now: '2024-12-01T04:00:00Z' });
}
const one = state => state.open[0] || state.closed[0];

// Entry at the zone, target 3R; the entry day itself can never reach the target.
let t = one(run(series([[125, 140, 119.5, 121], [121, 128, 120.5, 127], [127, 130, 126, 129]])));
assert.equal(t.entryDate, date(260)); assert.equal(t.entry, 120); assert.equal(t.target, 129); assert.equal(t.reason, 'target'); assert.equal(t.exitDate, date(262)); assert.ok(t.r > 2.8 && t.r < 3);
// Stop and target on one day count as the stop; a gap fills at the worse open.
assert.equal(one(run(series([[125, 126, 119, 121], [121, 135, 116, 130]]))).reason, 'stop');
t = one(run(series([[125, 126, 119, 121], [110, 111, 109, 110]]))); assert.equal(t.reason, 'gap'); assert.equal(t.exit, 110); assert.ok(t.r < -3);
// Opening below the zone, a weak market or an order stored too late never becomes a trade.
assert.equal(one(run(series([[117.5, 121, 117, 120]]))), undefined);
const weak = spy.map((b, i) => i < 200 ? b : [b[0], 50, 51, 49, 50, 1, 50]);
assert.equal(one(run(series([[125, 126, 119, 121]]), { spy: weak })), undefined);
assert.equal(one(run(series([[125, 126, 119, 121], [122, 123, 119, 121]]), { order: { activeFrom: date(261) } })), undefined, 'Only the first return counts');
// Time limit.
t = one(run(series(Array.from({ length: 130 }, () => [120.5, 122, 119.6, 121])))); assert.equal(t.reason, 'time'); assert.equal(t.days, 120);
// A 2:1 split halves the whole Yahoo history, the stored levels and result must follow.
const plain = series([[125, 126, 119, 121], [121, 128, 120.5, 127], [127, 130, 126, 129]]), halved = plain.map(b => [b[0], ...b.slice(1, 5).map(v => v / 2), b[5], b[6] / 2]);
const first = run(plain.slice(0, 261)), resumed = L.updateSwing(first, { prices: x => x === 'A' ? halved : spy, last: halved.at(-1)[0], orders: [], now: 'n' });
assert.equal(one(resumed).reason, 'target'); assert.equal(one(resumed).r, one(run(plain)).r, 'Daily steps and a split give the same result as one pass');
// Missing prices keep the trade open; a finished trade never changes.
const gone = L.updateSwing(first, { prices: x => x === 'A' ? null : spy, last: date(262), orders: [], now: 'n' }); assert.ok(gone.open[0].waitingForData);
assert.ok(one(run(plain)).control.ticker === 'B', 'Every trade gets a control company');
assert.equal(activeFrom('2026-12-24T04:41:00Z'), '2026-12-24'); assert.equal(activeFrom('2026-12-24T18:00:00Z'), '2026-12-25');
const zone = { lower: 118, upper: 120, atr: 1, baseDate: 'x', confirmedAt: date(255) }, orders = buildOrders({ ticker: 'A', bars: base(), zones: [zone], last: date(259), now: '2024-12-01T04:00:00Z', previous: new Map() });
assert.equal(orders.length, 1); assert.equal(orders[0].stop, 117.9);
assert.equal(buildOrders({ ticker: 'A', bars: base(), zones: [{ ...zone, upper: 125 }], last: date(259), now: '2024-12-01T04:00:00Z', previous: new Map() }).length, 0, 'A zone that was already touched is not offered');

assert.deepEqual(buildOrders({ ticker: 'A', bars: base(), zones: [{ ...zone, upper: 119.9, lower: 117 }, zone, { ...zone, lower: 110, upper: 112, baseDate: 'y' }], last: date(259), now: '2024-12-01T04:00:00Z', previous: new Map() }).map(o => o.upper), [120, 112], 'Overlapping zones are one order');

// Long-term: decision first, execution next session, finished period frozen, idle slots hold the index.
const S = (company, extra) => ({ company, discount: 1.2, momentum: 0.1, ...extra }), P = x => x === 'SPY' ? spy : x === 'UP' ? spy.map(b => [...b.slice(0, 6), b[4] ** 2]) : x === 'NONE' ? null : spy;
assert.deepEqual(L.chooseHoldings(['K', 'Z'], { K: S(0.6), Z: S(0.59), UP: S(0.9), DEAR: S(0.95, { discount: 0.9 }), WEAK: S(0.95, { momentum: -0.1 }) }), ['K', 'UP']);
let long = L.updateLong(L.empty().long, { prices: P, last: date(300), scores: { UP: S(0.9) }, quarter: '2024-09-30', now: 'n' });
assert.equal(long.periods[0].from, undefined);
long = L.updateLong(long, { prices: P, last: date(300), scores: { UP: S(0.9) }, quarter: '2024-09-30', now: 'n' }); assert.equal(long.periods.length, 1); assert.equal(long.periods[0].from, undefined);
long = L.updateLong(long, { prices: P, last: date(302), scores: {}, quarter: '2024-09-30', now: 'n' }); assert.equal(long.periods[0].from, date(301)); assert.equal(long.periods[0].cost, 0.00005);
const curve = L.longCurve(long, P, date(390)); assert.ok(curve.value > curve.market && curve.value < curve.market * 1.02);
long = L.updateLong(long, { prices: P, last: date(392), scores: { K: S(0.9) }, quarter: '2024-12-31', now: 'n' });
const closed = L.updateLong(long, { prices: P, last: date(395), scores: { K: S(0.9) }, quarter: '2024-12-31', now: 'n' });
assert.equal(closed.periods[0].to, date(393)); assert.deepEqual(closed.periods[1].holdings, ['K']); assert.equal(closed.periods[1].cost, 0.0001);
assert.ok(Math.abs(L.longCurve(closed, P, date(395)).market - spy[395][6] / spy[301][6]) < 1e-6);

const oldLedger = { ...L.empty(), swing: { ...L.empty().swing, closed: [{ id: 'a', r: 1 }] } }, tampered = { ...oldLedger, revision: 1, swing: { ...oldLedger.swing, closed: [{ id: 'a', r: 2 }] } };
assert.throws(() => checkAppendOnly(oldLedger, tampered), /Closed trades changed/); checkAppendOnly(oldLedger, { ...oldLedger, revision: 1 });
assert.equal(valid('{"schemaVersion":1}'), false); assert.equal(valid('not json'), false);
console.log('PASS: stock entries, stops, gaps, splits, time limit, control, first return, late orders, long-term periods and frozen history');
