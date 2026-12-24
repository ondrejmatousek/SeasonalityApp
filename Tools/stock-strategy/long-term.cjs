// Long-term strategy and factor evidence. Signals use data before the quarter end, trades happen at the next close.
const fs = require('node:fs');
const { ROOT, read, prices, indexAt, stats } = require('./data.cjs');
const COST = 0.001, SPLIT = '2020-01-01';
const scores = read('scores.json'), dates = Object.keys(scores).filter(date => date >= '2012-12-31');
const spy = prices('SPY').bars, cache = new Map();
const bars = ticker => { if (!cache.has(ticker)) cache.set(ticker, prices(ticker).bars); return cache.get(ticker); };
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const nextDay = date => spy[Math.min(spy.length - 1, indexAt(spy, date) + 1)][0];
const adjusted = (ticker, date) => { const b = bars(ticker); return b[indexAt(b, date)][6]; };
const ret = (ticker, a, b) => adjusted(ticker, b) / adjusted(ticker, a) - 1;
const tstat = a => { const m = mean(a); return m / Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) / a.length); };
const periods = dates.map((date, i) => ({ date, from: nextDay(date), to: i + 1 < dates.length ? nextDay(dates[i + 1]) : spy.at(-1)[0] })).filter(p => p.to > p.from);

// 1. What repeats: best minus average quintile, every quarter.
const factors = {};
for (const key of ['quality', 'growth', 'value', 'trend', 'company']) {
    const rows = periods.map(p => {
        const all = Object.entries(scores[p.date]).filter(([, r]) => Number.isFinite(r[key])).sort((a, b) => b[1][key] - a[1][key]).map(([t]) => ret(t, p.from, p.to));
        const n = Math.floor(all.length / 5);
        return { date: p.date, top: mean(all.slice(0, n)) - mean(all), bottom: mean(all.slice(-n)) - mean(all) };
    });
    const part = list => ({ topPerYear: +(mean(list.map(r => r.top)) * 400).toFixed(2), t: +tstat(list.map(r => r.top)).toFixed(2), bottomPerYear: +(mean(list.map(r => r.bottom)) * 400).toFixed(2), quartersWon: Math.round(list.filter(r => r.top > 0).length / list.length * 100) });
    factors[key] = { early: part(rows.filter(r => r.date < SPLIT)), late: part(rows.filter(r => r.date >= SPLIT)) };
}

// 2. Portfolio with the rules proposed in advance. Unused money stays in the index.
function portfolio({ buy = 0.8, keep = 0.6, discount = 1, trend = 0, slots = 20, pick = 'company', random = null } = {}) {
    let held = new Map(), value = 1, turnover = 0; const curve = [[periods[0].from, 1]], count = [];
    for (const p of periods) {
        const now = scores[p.date];
        const next = new Map([...held].filter(([t]) => (now[t]?.company ?? -1) >= keep));
        // Random control: same number of slots and the same holding rhythm, but no company selection.
        if (random) { next.clear(); for (const [t] of held) if (now[t] && random() > 0.065) next.set(t, 1); }
        const fresh = random ? Object.entries(now).filter(([t]) => !next.has(t)).map(x => [random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]).slice(0, slots - next.size) : Object.entries(now).filter(([t, r]) => !next.has(t) && r.company >= buy && (discount === null || r.discount >= discount) && (trend === null || r.momentum >= trend))
            .sort((a, b) => b[1][pick] - a[1][pick]).slice(0, slots - next.size);
        for (const [t] of fresh) next.set(t, 1);
        const weights = new Map([...next.keys()].map(t => [t, 1 / slots]));
        const old = new Map([...held.keys()].map(t => [t, 1 / slots]));
        const traded = [...new Set([...weights.keys(), ...old.keys()])].reduce((s, t) => s + Math.abs((weights.get(t) || 0) - (old.get(t) || 0)), 0);
        const rest = 1 - next.size / slots;
        value *= 1 - traded * COST * 2;
        turnover += traded;
        value *= 1 + [...weights].reduce((s, [t, w]) => s + w * ret(t, p.from, p.to), 0) + rest * (adjustedSpy(p.to) / adjustedSpy(p.from) - 1);
        curve.push([p.to, value]); count.push(next.size); held = next;
    }
    return { curve, positions: mean(count), turnover: turnover / (periods.length / 4), held: [...held.keys()] };
}
function adjustedSpy(date) { return spy[indexAt(spy, date)][6]; }
const spyCurve = [[periods[0].from, 1], ...periods.map(p => [p.to, adjustedSpy(p.to) / adjustedSpy(periods[0].from)])];
let equal = 1; const equalCurve = [[periods[0].from, 1], ...periods.map(p => { const list = Object.keys(scores[p.date]); equal *= 1 + mean(list.map(t => ret(t, p.from, p.to))); return [p.to, equal]; })];
const cut = (curve, late) => late ? curve.filter(([d]) => d >= SPLIT) : curve.filter(([d]) => d <= '2020-01-05');
const show = curve => Object.fromEntries([['early', cut(curve, false)], ['late', cut(curve, true)], ['all', curve]].map(([k, c]) => { const s = stats(c); return [k, { cagr: +s.cagr.toFixed(1), dd: +s.maxDrawdown.toFixed(0) }]; }));
const variants = {
    'proposed: quality+growth, discount, trend': {}, 'without discount': { discount: null }, 'without trend': { trend: null },
    'only quality+growth': { discount: null, trend: null }, 'discount only filter -10%': { discount: 1.1, trend: null }
};
const result = { asOf: spy.at(-1)[0], from: periods[0].from, factors, index: show(spyCurve), equalWeight: show(equalCurve), variants: {} };
for (const [name, options] of Object.entries(variants)) { const p = portfolio(options); result.variants[name] = { ...show(p.curve), positions: +p.positions.toFixed(1), turnoverPerYear: +p.turnover.toFixed(2) }; }
let seed = 20261224; const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const luck = Array.from({ length: 300 }, () => stats(portfolio({ random }).curve).cagr).sort((a, b) => a - b);
result.random = { runs: luck.length, p5: +luck[15].toFixed(1), median: +luck[150].toFixed(1), p95: +luck[284].toFixed(1), proposedBeats: Math.round(luck.filter(x => x < stats(portfolio().curve).cagr).length / luck.length * 100) };
console.log('random 20-stock portfolios, CAGR', result.random);
fs.writeFileSync(ROOT + '/long-term.json', JSON.stringify(result, null, 1));
console.table(Object.fromEntries(Object.entries(factors).flatMap(([k, v]) => [[k + ' 2013-19', v.early], [k + ' 2020-26', v.late]])));
const flat = v => ({ '13-19': v.early.cagr, '20-26': v.late.cagr, all: v.all.cagr, dd: v.all.dd, positions: v.positions, turnover: v.turnoverPerYear });
console.table({ 'S&P 500 (SPY)': flat(result.index), 'equal weight same stocks': flat(result.equalWeight), ...Object.fromEntries(Object.entries(result.variants).map(([k, v]) => [k, flat(v)])) });
