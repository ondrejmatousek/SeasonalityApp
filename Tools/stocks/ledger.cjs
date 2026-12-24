// Forward test of two frozen rule sets. The ledger only grows: finished trades and periods are never recalculated.
// Bars are [date,open,high,low,close,volume,adjclose]; stored prices keep the split basis of their registration day.
const SWING = Object.freeze({ version: 'stock-swing-v1', quality: 0.6, target: 3, limit: 120, stopAtr: 0.1, zoneAge: 252, cost: 0.001 });
const LONG = Object.freeze({ version: 'stock-long-v1', buy: 0.8, keep: 0.6, discount: 1, momentum: 0, slots: 20, cost: 0.001 });
const at = (bars, date) => { let lo = 0, hi = bars.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (bars[mid][0] <= date) lo = mid + 1; else hi = mid; } return lo - 1; };
const sma = (bars, i, n = 200) => { if (i < n - 1) return null; let sum = 0; for (let k = i - n + 1; k <= i; k++) sum += bars[k][4]; return sum / n; };
const above = (bars, i) => { const average = sma(bars, i); return average !== null && bars[i][4] > average; };
const round = value => Number(value.toPrecision(9));
const empty = () => ({ schemaVersion: 1, revision: 0, swing: { version: SWING.version, startedAt: null, orders: [], open: [], closed: [] }, long: { version: LONG.version, startedAt: null, periods: [] } });

// A split changes the whole Yahoo history; compare the reference close to find the current basis.
function basis(item, bars) {
    const i = at(bars, item.refDate);
    if (i < 0 || bars[i][0] !== item.refDate) return null;
    const ratio = bars[i][4] / item.refClose;
    return Math.abs(ratio - 1) < 0.002 ? 1 : ratio;
}
// Same execution as the backtest: stop before target within one day, no target on the entry day, gaps at the open.
function advance(trade, bars, last) {
    const factor = basis(trade, bars), entryIndex = at(bars, trade.entryDate);
    if (factor === null || bars[entryIndex]?.[0] !== trade.entryDate) return { ...trade, waitingForData: true };
    const entry = trade.entry * factor, stop = trade.stop * factor, goal = trade.target * factor;
    for (let k = trade.through ? at(bars, trade.through) + 1 : entryIndex; k < bars.length && bars[k][0] <= last; k++) {
        const [date, open, high, low, close] = bars[k];
        let price = null, reason;
        if (k > entryIndex && open <= stop) { price = open; reason = 'gap'; } else if (low <= stop) { price = stop; reason = 'stop'; }
        else if (k > entryIndex && high >= goal) { price = Math.max(open, goal); reason = 'target'; }
        else if (k - entryIndex >= SWING.limit) { price = close; reason = 'time'; }
        if (price !== null) {
            const dividends = k > entryIndex ? (bars[k][6] / close) / (bars[entryIndex][6] / bars[entryIndex][4]) : 1;
            const result = price / entry * dividends * (1 - SWING.cost) / (1 + SWING.cost) - 1;
            const { waitingForData, ...rest } = trade;
            return { ...rest, through: date, exitDate: date, exit: round(price / factor), reason, result: round(result), r: round(result / ((entry - stop) / entry)), days: k - entryIndex };
        }
        trade = { ...trade, through: date };
    }
    const { waitingForData, ...rest } = trade;
    return rest;
}
function hash(text) { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; }

// orders carry only facts known when they were stored; later days are checked against the previous close.
function fillOrders(state, prices, last) {
    const spy = prices('SPY'), filled = [], held = new Set(state.open.filter(t => !t.exitDate).map(t => t.ticker));
    for (const order of state.orders) {
        const bars = prices(order.ticker), factor = bars && basis(order, bars);
        if (!factor || held.has(order.ticker)) continue;
        const upper = order.upper * factor, lower = order.lower * factor, stop = order.stop * factor;
        for (let k = at(bars, order.refDate) + 1; k < bars.length && bars[k][0] <= last; k++) {
            const [date, open, , low] = bars[k];
            if (low > upper) continue;
            const day = at(spy, bars[k - 1][0]);
            if (date >= order.activeFrom && open > lower && above(spy, day) && above(bars, k - 1)) {
                const entry = Math.min(open, upper);
                filled.push({ id: order.id + '@' + date, ticker: order.ticker, zone: { lower: order.lower, upper: order.upper, baseDate: order.baseDate, confirmedAt: order.confirmedAt }, registeredAt: order.registeredAt, refDate: order.refDate, refClose: order.refClose,
                    entryDate: date, entry: round(entry / factor), stop: order.stop, target: round((entry + SWING.target * (entry - stop)) / factor), universe: order.universe });
                held.add(order.ticker);
            }
            break; // Only the first return counts, traded or not.
        }
    }
    return filled;
}
// Control: another eligible company bought at the open of the same day with the same stop distance. The choice is fixed by the trade id.
function control(trade, prices) {
    const names = trade.universe.filter(t => t !== trade.ticker).sort();
    for (let n = 0; n < names.length; n++) {
        const ticker = names[(hash(trade.id) + n) % names.length], bars = prices(ticker), i = bars ? at(bars, trade.entryDate) : -1;
        if (i < 1 || bars[i][0] !== trade.entryDate) continue;
        const entry = bars[i][1], stop = entry * trade.stop / trade.entry;
        return { ticker, refDate: trade.entryDate, refClose: bars[i][4], entryDate: trade.entryDate, entry: round(entry), stop: round(stop), target: round(entry + SWING.target * (entry - stop)) };
    }
    return null;
}
function updateSwing(state, { prices, last, orders, now }) {
    const next = { ...state, startedAt: state.startedAt || now };
    const fresh = fillOrders(state, prices, last).map(trade => { const paired = control(trade, prices), { universe, ...rest } = trade; return { ...rest, control: paired }; });
    const spy = prices('SPY'), step = trade => {
        const bars = prices(trade.ticker), done = trade.exitDate ? trade : bars ? advance(trade, bars, last) : { ...trade, waitingForData: true };
        const other = trade.control, otherBars = other && prices(other.ticker);
        const paired = !other || other.exitDate ? other : otherBars ? advance(other, otherBars, last) : { ...other, waitingForData: true };
        const result = { ...done, control: paired };
        if (done.exitDate && done.market === undefined) result.market = round(spy[at(spy, done.exitDate)][6] / spy[at(spy, done.entryDate)][6] - 1);
        return result;
    };
    const all = [...state.open, ...fresh].map(step), finished = t => t.exitDate && (!t.control || t.control.exitDate);
    next.open = all.filter(t => !finished(t));
    next.closed = [...state.closed, ...all.filter(finished)];
    const held = new Set(next.open.filter(t => !t.exitDate).map(t => t.ticker));
    next.orders = orders.filter(order => !held.has(order.ticker));
    return next;
}

// Portfolio value within a period; weights drift, idle slots hold the index.
function periodReturn(period, prices, date) {
    const total = (ticker, from) => { const bars = prices(ticker); if (!bars) return null; const a = at(bars, from), b = at(bars, date); return a < 0 ? null : bars[b][6] / bars[a][6]; };
    const market = total('SPY', period.from);
    let value = 0, missing = [];
    for (const ticker of period.holdings) { const x = total(ticker, period.from); if (x === null) missing.push(ticker); value += (x ?? 1) / LONG.slots; }
    return { value: value + (1 - period.holdings.length / LONG.slots) * market, market, missing };
}
function chooseHoldings(held, scores) {
    const kept = held.filter(t => (scores[t]?.company ?? -1) >= LONG.keep);
    const fresh = Object.entries(scores).filter(([t, r]) => !kept.includes(t) && r.company >= LONG.buy && r.discount >= LONG.discount && r.momentum >= LONG.momentum)
        .sort((a, b) => b[1].company - a[1].company || a[0].localeCompare(b[0])).slice(0, LONG.slots - kept.length).map(([t]) => t);
    return [...kept, ...fresh].sort();
}
function updateLong(state, { prices, last, scores, quarter, now }) {
    const periods = state.periods.map(p => ({ ...p })), spy = prices('SPY');
    let current = periods.at(-1);
    // A decision is stored first; it is executed at the close of the next session.
    if (current && !current.from) {
        const i = at(spy, current.decidedOn) + 1;
        if (i < spy.length && spy[i][0] <= last) {
            current.from = spy[i][0];
            const before = periods.at(-2);
            if (before) { const done = periodReturn(before, prices, current.from); before.to = current.from; before.value = round(done.value); before.market = round(done.market); }
            const old = new Set(before?.holdings || []), changes = current.holdings.filter(t => !old.has(t)).length + [...old].filter(t => !current.holdings.includes(t)).length;
            current.cost = round(changes / LONG.slots * LONG.cost);
        }
    }
    if (!current || (current.from && quarter > current.quarter)) periods.push({ quarter, decidedOn: last, decidedAt: now, holdings: chooseHoldings(current?.holdings || [], scores) });
    return { ...state, startedAt: state.startedAt || now, periods };
}
function longCurve(state, prices, last) {
    let value = 1, market = 1;
    for (const p of state.periods) {
        if (!p.from) break;
        const step = p.to ? p : periodReturn(p, prices, last);
        value *= (1 - p.cost) * step.value; market *= step.market;
    }
    return { value, market };
}
module.exports = { SWING, LONG, empty, at, sma, above, basis, advance, fillOrders, control, updateSwing, updateLong, chooseHoldings, periodReturn, longCurve, round };
