// Swing strategy: first return into a weekly demand zone. Every trade is compared with random entries into the same stock.
const fs = require('node:fs');
const { ROOT, read, memberships, isMember, prices, indexAt, stats } = require('./data.cjs');
const COST = 0.001, SPLIT = '2016-01-01', FROM = '2001-01-01', CONTROLS = 10;
const members = memberships(), zones = read('zones.json'), scores = read('scores.json'), quarters = Object.keys(scores);
const spy = prices('SPY').bars, mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const average = (bars, n) => { const out = []; let sum = 0; bars.forEach((b, i) => { sum += b[4]; if (i >= n) sum -= bars[i - n][4]; out.push(i >= n - 1 ? sum / n : null); }); return out; };
const spyAverage = average(spy, 200), marketUp = new Map(spy.map((b, i) => [b[0], spyAverage[i] !== null && b[4] > spyAverage[i]]));
// Deterministic generator, so the study gives the same answer every time.
let seed = 20261224; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

// Inside one daily candle the order of prices is unknown: the stop is always assumed first, the target never on the entry day.
function simulate(bars, i, entry, stop, target, limit) {
    const goal = entry + (entry - stop) * target; let k = i, exit = null;
    for (; k < bars.length; k++) {
        const [, open, high, low, close] = bars[k];
        if (k > i && open <= stop) exit = open; else if (low <= stop) exit = stop;
        else if (k > i && high >= goal) exit = Math.max(open, goal);
        else if (k - i >= limit || k === bars.length - 1) exit = close;
        if (exit !== null) break;
    }
    const dividends = k > i ? (bars[k][6] / bars[k][4]) / (bars[i][6] / bars[i][4]) : 1;
    const result = exit / entry * dividends * (1 - COST) / (1 + COST) - 1;
    return { exitIndex: k, exitPrice: exit, result, r: result / ((entry - stop) / entry) };
}
const VARIANTS = {};
for (const target of [2, 3]) for (const limit of [60, 120]) for (const trend of [false, true]) for (const quality of [false, true])
    VARIANTS[`${target}R ${limit}d${trend ? ' stock>SMA200' : ''}${quality ? ' quality' : ''}`] = { target, limit, trend, quality };
const trades = Object.fromEntries(Object.keys(VARIANTS).map(name => [name, []]));

for (const [ticker, list] of Object.entries(zones)) {
    const bars = prices(ticker).bars, sma = average(bars, 200), intervals = members.get(ticker);
    const allowed = (i, v) => {
        const date = bars[i - 1]?.[0];
        if (i < 253 || date < FROM || !marketUp.get(date) || !isMember(intervals, date) || (v.trend && !(bars[i - 1][4] > sma[i - 1]))) return false;
        if (!v.quality) return true;
        const quarter = quarters.filter(q => q < date).at(-1);
        return (scores[quarter]?.[ticker]?.company ?? -1) >= 0.6;
    };
    for (const zone of list) {
        const start = indexAt(bars, zone.from) + 1; let i = start;
        while (i < bars.length && bars[i][3] > zone.upper && i - start <= 252) i++;
        if (i >= bars.length || i - start > 252 || bars[i][1] <= zone.lower) continue; // Never revisited, or gapped straight through.
        const entry = Math.min(bars[i][1], zone.upper), stop = zone.lower - 0.1 * zone.atr, distance = (entry - stop) / entry;
        if (!(stop > 0) || !(distance > 0.005)) continue;
        for (const [name, v] of Object.entries(VARIANTS)) {
            if (!allowed(i, v)) continue;
            const main = simulate(bars, i, entry, stop, v.target, v.limit), control = [];
            for (let n = 0; n < 60 && control.length < CONTROLS; n++) {
                const j = i + Math.floor(random() * 253) - 126;
                if (j <= 0 || j >= bars.length - 1 || !allowed(j, v)) continue;
                control.push(simulate(bars, j, bars[j][1], bars[j][1] * (1 - distance), v.target, v.limit));
            }
            trades[name].push({ ticker, date: bars[i][0], end: bars[main.exitIndex][0], entry, distance, r: main.r, result: main.result, days: main.exitIndex - i,
                momentum: bars[i - 21][6] / bars[i - 252][6], control: control.length ? mean(control.map(c => c.r)) : null, controlResult: control.length ? mean(control.map(c => c.result)) : null });
        }
    }
}
function summary(list) {
    if (!list.length) return null;
    const paired = list.filter(t => t.control !== null), months = new Map();
    // Trades in one month move together, so significance is computed from monthly averages.
    for (const t of paired) { const m = t.date.slice(0, 7); if (!months.has(m)) months.set(m, []); months.get(m).push(t.r - t.control); }
    const diff = [...months.values()].map(mean), avg = mean(diff), sd = Math.sqrt(diff.reduce((s, x) => s + (x - avg) ** 2, 0) / (diff.length - 1));
    const wins = list.filter(t => t.r > 0), gain = wins.reduce((s, t) => s + t.r, 0), loss = -list.filter(t => t.r <= 0).reduce((s, t) => s + t.r, 0);
    return { trades: list.length, winRate: Math.round(wins.length / list.length * 100), avgR: +mean(list.map(t => t.r)).toFixed(3), randomR: +mean(paired.map(t => t.control)).toFixed(3), avgPct: +(mean(list.map(t => t.result)) * 100).toFixed(2), randomPct: +(mean(paired.map(t => t.controlResult)) * 100).toFixed(2), t: +(avg / (sd / Math.sqrt(diff.length))).toFixed(2), profitFactor: +(gain / loss).toFixed(2), days: Math.round(mean(list.map(t => t.days))) };
}
// Account view: at most ten positions, 1 % risk, 10 % of equity each, strongest 12-month trend first; idle money earns nothing.
function account(list, from, to) {
    const days = spy.map(b => b[0]).filter(d => d >= from && d <= to), byDay = new Map(), cache = new Map();
    for (const t of list) if (t.date >= from && t.date <= to) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
    let cash = 1, open = []; const curve = [[days[0], 1]]; let exposure = 0;
    const price = (t, d) => { if (!cache.has(t.ticker)) cache.set(t.ticker, prices(t.ticker).bars); const b = cache.get(t.ticker); return b[indexAt(b, d)][4]; };
    for (const d of days) {
        const equity = cash + open.reduce((s, p) => s + p.size * p.last, 0);
        for (const t of (byDay.get(d) || []).sort((a, b) => b.momentum - a.momentum)) {
            if (open.length >= 10 || open.some(p => p.t.ticker === t.ticker)) continue;
            const size = Math.min(0.1, 0.01 / t.distance) * equity; if (size > cash) continue;
            cash -= size; open.push({ t, size, last: 1 });
        }
        for (const p of open) p.last = price(p.t, d) / p.t.entry;
        for (const p of open.filter(p => p.t.end <= d)) cash += p.size * (1 + p.t.result);
        open = open.filter(p => p.t.end > d);
        const value = cash + open.reduce((s, p) => s + p.size * p.last, 0);
        exposure += 1 - cash / value; curve.push([d, value]);
    }
    const s = stats(curve); return { cagr: +s.cagr.toFixed(1), maxDrawdown: +s.maxDrawdown.toFixed(0), invested: Math.round(exposure / days.length * 100) };
}
const last = spy.at(-1)[0], result = { split: SPLIT, asOf: last, variants: {} };
const benchmark = (from, to) => { const s = stats(spy.filter(b => b[0] >= from && b[0] <= to).map(b => [b[0], b[6]])); return { cagr: +s.cagr.toFixed(1), maxDrawdown: +s.maxDrawdown.toFixed(0) }; };
for (const [name, list] of Object.entries(trades)) result.variants[name] = { early: summary(list.filter(t => t.date < SPLIT)), late: summary(list.filter(t => t.date >= SPLIT)) };
console.log('EARLY'); console.table(Object.fromEntries(Object.entries(result.variants).map(([k, v]) => [k, v.early])));
console.log('LATE'); console.table(Object.fromEntries(Object.entries(result.variants).map(([k, v]) => [k, v.late])));
result.account = {};
for (const name of ['3R 60d', '3R 120d stock>SMA200', '3R 120d stock>SMA200 quality', '2R 60d stock>SMA200 quality']) {
    const from = VARIANTS[name].quality ? '2012-04-01' : FROM;
    result.account[name] = { early: account(trades[name], from, '2015-12-31'), late: account(trades[name], SPLIT, last), indexEarly: benchmark(from, '2015-12-31'), indexLate: benchmark(SPLIT, last) };
}
console.table(Object.fromEntries(Object.entries(result.account).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([p, s]) => [p, `${s.cagr}% / ${s.maxDrawdown}%${s.invested ? ' inv ' + s.invested + '%' : ''}`]))])));
fs.writeFileSync(ROOT + '/swing.json', JSON.stringify(result, null, 1));
fs.writeFileSync(ROOT + '/swing-trades.json', JSON.stringify(trades['3R 120d stock>SMA200']));
