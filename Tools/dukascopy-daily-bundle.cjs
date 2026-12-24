// Daily price bundle for Seasonality/Screener: committed Dukascopy history seed + newest bars from Dukascopy SQL.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const registry = require('./dukascopy-instruments.json');
const quarantine = require('./dukascopy-d1-quarantine.json').sessions;
const SEED = 'data/market-history/dukascopy-d1-v1.json.gz';
const MIN_YEARS = 5;
const sha = value => createHash('sha256').update(value).digest('hex');
const iso = timestamp => new Date(timestamp * 1000).toISOString().slice(0, 10);
const ny = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });

function readSeed(file = SEED) {
    const bytes = fs.readFileSync(file);
    const digest = sha(bytes);
    assert.equal(digest, fs.readFileSync(file + '.sha256', 'utf8').trim(), 'Dukascopy history seed changed');
    const seed = JSON.parse(zlib.gunzipSync(bytes));
    assert.equal(seed.schemaVersion, 1);
    assert.equal(seed.provider, 'Dukascopy');
    assert.equal(seed.priceSide, 'BID');
    return { ...seed, sha256: digest };
}

// SQL keeps the first observation of every bar, so it wins wherever both sources overlap.
function merge(seedBars, sqlRows, key) {
    assert.ok(sqlRows.length, 'Missing Dukascopy SQL D1 ' + key);
    const history = seedBars.map(([timestamp, open, high, low, close]) => ({ timestamp, open, high, low, close }));
    const recent = sqlRows.map(({ timestamp, open, high, low, close }) => ({ timestamp, open, high, low, close }));
    const start = recent[0].timestamp;
    assert.ok(history.at(-1).timestamp >= start - 7 * 86400, 'Gap between history seed and SQL ' + key);
    const seeded = new Map(history.map(bar => [bar.timestamp, bar]));
    const overlap = recent.filter(bar => seeded.has(bar.timestamp));
    assert.ok(overlap.length >= 20, 'History seed and SQL do not share sessions ' + key);
    const differing = overlap.filter(bar => Math.abs(bar.close / seeded.get(bar.timestamp).close - 1) > 0.002);
    assert.ok(differing.length <= overlap.length * 0.02, 'History seed and SQL disagree ' + key);
    const bars = [...history.filter(bar => bar.timestamp < start), ...recent];
    bars.forEach((bar, i) => {
        assert.ok(i === 0 || bar.timestamp > bars[i - 1].timestamp, 'Unordered D1 ' + key);
        assert.ok(bar.low > 0 && bar.low <= Math.min(bar.open, bar.close) && bar.high >= Math.max(bar.open, bar.close), 'Invalid D1 OHLC ' + key);
    });
    return bars;
}

function completeYears(bars, currentYear) {
    const years = new Map();
    for (const { date } of bars) {
        const year = Number(date.slice(0, 4)), span = years.get(year) || [date, date];
        years.set(year, [span[0], date]);
    }
    return [...years].filter(([year, [first, last]]) => year < currentYear && first.slice(5) <= '01-10' && last.slice(5) >= '12-20').length;
}

function build(source, output, seed = readSeed()) {
    assert.equal(source.provider, 'Dukascopy');
    assert.equal(source.priceSide, 'BID');
    output = path.resolve(output);
    assert.ok(output.startsWith(path.resolve('artifacts') + path.sep));
    fs.mkdirSync(output, { recursive: true });
    const asOf = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(source.builtAt));
    const groups = new Map();
    for (const row of source.rows.filter(row => row.interval === 'D1')) {
        if (!groups.has(row.key)) groups.set(row.key, []);
        groups.get(row.key).push(row);
    }
    const entries = [];
    for (const key of [...registry.fx, ...Object.keys(registry.cfd)]) {
        const isFx = registry.fx.includes(key);
        const assetKey = key === 'XAGUSD' ? 'SILVER' : key;
        const symbol = 'DUKASCOPY:' + (isFx ? key.slice(0, 3) + '-' + key.slice(3) : registry.cfd[key]);
        assert.ok(seed.instruments[key], 'Missing history seed ' + key);
        const bars = merge(seed.instruments[key].bars, groups.get(key) || [], key)
            .map(bar => ({ ...bar, date: isFx ? ny.format(new Date((bar.timestamp + 86400) * 1000)) : iso(bar.timestamp) }))
            // Known provider errors are left out, never corrected or interpolated.
            .filter(bar => bar.date < asOf && !quarantine[key]?.includes(bar.date));
        const years = completeYears(bars, Number(asOf.slice(0, 4)));
        if (years < MIN_YEARS) {
            entries.push({ assetKey, status: 'unavailable', provider: 'Dukascopy', error: `Dukascopy history starts ${bars[0].date}; only ${years} complete years, ${MIN_YEARS} required` });
            continue;
        }
        const id = 'dukascopy-bid:' + symbol;
        const metadata = {
            id, assetKey, provider: 'Dukascopy', providerSymbol: symbol, sourceIdentity: id,
            status: 'daily-connected', dailyStatus: 'daily-connected', instrumentKind: isFx ? 'spot-forex' : 'cfd',
            assetClass: isFx ? 'forex' : ['NDX', 'SPX'].includes(key) ? 'index' : 'commodity',
            timeframe: '1D', timezone: isFx ? 'America/New_York' : 'UTC',
            sessionContract: isFx ? 'NY17 session-end-date' : 'Dukascopy native UTC daily candle',
            priceType: 'BID', historicalSource: 'data/market-history/dukascopy-d1-v1.json.gz',
            dailySource: 'Direct Dukascopy GitHub Actions collection',
            review: 'Independent Dukascopy history; no cross-provider concatenation',
            quarantinedSessions: quarantine[key]?.length || 0,
            count: bars.length, firstDate: bars[0].date, lastDate: bars.at(-1).date
        };
        const body = JSON.stringify({ ...metadata, prices: bars.map(bar => [bar.date, bar.close]) });
        const file = key + '.' + sha(body).slice(0, 20) + '.json';
        fs.writeFileSync(path.join(output, file), body);
        entries.push({ ...metadata, file });
    }
    for (const [assetKey, error] of Object.entries(registry.unavailable))
        entries.push({ assetKey, status: 'unavailable', provider: 'Dukascopy', error });
    const bundle = { schemaVersion: 1, version: 'dukascopy-direct-bid-v1', builtAt: source.builtAt, seedSha256: seed.sha256, entries,
        ingestion: { inputSha256: sha(JSON.stringify(source)), instruments: [] } };
    fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(bundle));
    console.log(JSON.stringify({ bundle: path.join(output, 'manifest.json'), connected: entries.filter(e => e.file).length, unavailable: entries.filter(e => !e.file).map(e => e.assetKey) }));
    return bundle;
}

module.exports = { build, merge, completeYears, readSeed };
if (require.main === module) build(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), process.argv[3]);
