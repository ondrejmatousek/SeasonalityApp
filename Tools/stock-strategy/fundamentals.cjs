// Quarterly point-in-time scores. A fact is visible only after its SEC filing date; restated values never leak backwards.
const fs = require('node:fs');
const { ROOT, read, memberships, isMember, prices, facts, indexAt } = require('./data.cjs');
const DAY = 86400000;
const TAGS = {
    revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'RevenuesNetOfInterestExpense'],
    operating: ['OperatingIncomeLoss'], income: ['NetIncomeLoss', 'ProfitLoss'], assets: ['Assets'],
    equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
    cash: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
    capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
    shares: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasic']
};
function annual(all, names) {
    // [fiscal end, filed, value]; tags are merged so a company switching tags keeps its history.
    const rows = [];
    names.forEach((name, priority) => {
        for (const list of Object.values(all[name]?.units || {})) for (const f of list) {
            if (!/^10-K/.test(f.form) || !Number.isFinite(f.val)) continue;
            if (f.start) { const days = (Date.parse(f.end) - Date.parse(f.start)) / DAY; if (days < 340 || days > 380) continue; }
            rows.push([f.end, f.filed, f.val, priority]);
        }
    });
    return rows.sort((a, b) => a[1].localeCompare(b[1]));
}
function known(rows, date) {
    const byEnd = new Map();
    for (const [end, filed, value, priority] of rows) {
        if (filed >= date) break;
        const old = byEnd.get(end);
        if (!old || priority <= old.priority) byEnd.set(end, { value, filed, priority });
    }
    return [...byEnd].sort((a, b) => a[0].localeCompare(b[0])).map(([end, x]) => ({ end, ...x }));
}
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };

const spy = prices('SPY').bars, lastSession = spy.at(-1)[0], quarters = [];
for (let year = 2010; year <= Number(lastSession.slice(0, 4)); year++) for (const month of ['03', '06', '09', '12']) quarters.push(`${year}-${month}-${['03', '12'].includes(month) ? 31 : 30}`);
const dates = quarters.filter(date => date <= lastSession);
const members = memberships(), snapshots = Object.fromEntries(dates.map(date => [date, {}]));
for (const { ticker, sector } of read('companies.json')) {
    const price = prices(ticker), all = facts(ticker);
    if (!price?.bars?.length || !all || !members.has(ticker)) continue;
    const series = Object.fromEntries(Object.entries(TAGS).map(([key, names]) => [key, annual(all, names)]));
    const yields = [];
    for (const date of dates) {
        const i = indexAt(price.bars, date);
        if (i < 252 || Date.parse(date) - Date.parse(price.bars[i][0]) > 7 * DAY) continue;
        const now = Object.fromEntries(Object.entries(series).map(([key, rows]) => [key, known(rows, date)]));
        const last = now.income.at(-1);
        if (!last || Date.parse(date) - Date.parse(last.end) > 500 * DAY) continue;
        const at = (key, end) => now[key].find(x => x.end === end)?.value;
        const assets = at('assets', last.end), equity = at('equity', last.end), shares = now.shares.at(-1), revenue = at('revenue', last.end);
        const cash = at('cash', last.end), capex = at('capex', last.end) ?? 0;
        // Reported share counts are expressed in today's split terms, matching Yahoo prices.
        const split = shares ? price.splits.filter(([day]) => day > shares.filed).reduce((n, [, ratio]) => n * ratio, 1) : 1;
        const cap = shares ? shares.value * split * price.bars[i][4] : null;
        const own = cap ? { earnings: last.value / cap, sales: revenue ? revenue / cap : null } : null;
        const history = yields.slice(-20);
        const relative = key => { const h = history.map(x => x[key]).filter(Number.isFinite), m = median(h); return own && Number.isFinite(own[key]) && h.length >= 8 && m > 0 ? own[key] / m : null; };
        const discounts = [relative('earnings'), relative('sales')].filter(Number.isFinite);
        if (own) yields.push(own);
        const ends = now.income.slice(-5).map(x => x.end), margins = ends.map(end => at('income', end) / at('revenue', end)).filter(Number.isFinite);
        const past = now.revenue.filter(x => Date.parse(last.end) - Date.parse(x.end) >= 2.9 * 365 * DAY).slice(-3)[0];
        const span = past ? (Date.parse(last.end) - Date.parse(past.end)) / DAY / 365.25 : null;
        const pastIncome = past ? at('income', past.end) : null;
        const j = indexAt(spy, date);
        snapshots[date][ticker] = {
            sector, member: isMember(members.get(ticker), date),
            profitability: assets ? (at('operating', last.end) ?? last.value) / assets : null,
            cashReturn: assets && Number.isFinite(cash) ? (cash - capex) / assets : null,
            stability: margins.length >= 3 ? -Math.sqrt(mean(margins.map(x => (x - mean(margins)) ** 2))) : null,
            solvency: assets && Number.isFinite(equity) ? equity / assets : null,
            revenueGrowth: past && revenue > 0 && past.value > 0 ? (revenue / past.value) ** (1 / span) - 1 : null,
            incomeGrowth: past && assets && Number.isFinite(pastIncome) ? (last.value - pastIncome) / assets : null,
            discount: discounts.length ? mean(discounts) : null,
            momentum: price.bars[i - 21][6] / price.bars[i - 252][6] - spy[j - 21][6] / spy[j - 252][6]
        };
    }
}
const GROUPS = { quality: ['profitability', 'cashReturn', 'stability', 'solvency'], growth: ['revenueGrowth', 'incomeGrowth'], value: ['discount'], trend: ['momentum'] };
for (const date of dates) {
    const rows = Object.values(snapshots[date]).filter(row => row.member), ranks = {};
    for (const key of Object.values(GROUPS).flat()) {
        const sorted = rows.filter(row => Number.isFinite(row[key])).sort((a, b) => a[key] - b[key]);
        sorted.forEach((row, i) => { (row.rank ??= {})[key] = sorted.length > 1 ? i / (sorted.length - 1) : 0.5; });
    }
    for (const row of rows) for (const [group, keys] of Object.entries(GROUPS)) {
        const values = keys.map(key => row.rank?.[key]).filter(Number.isFinite);
        row[group] = values.length >= Math.ceil(keys.length / 2) ? mean(values) : null;
    }
    // Percentile of the combined company score, equal weights fixed in advance.
    const scored = rows.filter(row => Number.isFinite(row.quality) && Number.isFinite(row.growth)).sort((a, b) => a.quality + a.growth - b.quality - b.growth);
    scored.forEach((row, i) => { row.company = i / (scored.length - 1); });
    snapshots[date] = Object.fromEntries(Object.entries(snapshots[date]).filter(([, row]) => row.member).map(([ticker, { rank, ...row }]) => [ticker, row]));
}
fs.writeFileSync(ROOT + '/scores.json', JSON.stringify(snapshots));
console.log('scored companies', JSON.stringify(Object.fromEntries(dates.filter((_, i) => i % 8 === 0).map(date => [date, [Object.keys(snapshots[date]).length, Object.values(snapshots[date]).filter(r => Number.isFinite(r.company)).length, Object.values(snapshots[date]).filter(r => Number.isFinite(r.value)).length]]))));
