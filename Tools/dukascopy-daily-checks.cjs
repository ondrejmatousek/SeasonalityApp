// Offline rules for the Dukascopy daily bundle, its retired predecessor and the Data view.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { merge, completeYears, build, readSeed } = require('./dukascopy-daily-bundle.cjs');
const registry = require('./dukascopy-instruments.json');
const ui = require('../wwwroot/js/data-runs.js');
const DAY = 86400, start = Date.UTC(2020, 0, 1) / 1000;
const seedBar = (i, close = 100) => [start + i * DAY, close, close + 1, close - 1, close];
const row = (i, close = 100, extra = {}) => ({ timestamp: start + i * DAY, open: close, high: close + 1, low: close - 1, close, ...extra });
const range = (from, to, make) => Array.from({ length: to - from }, (_, i) => make(from + i));

const merged = merge(range(0, 60, i => seedBar(i)), range(30, 90, i => row(i, 100.1)), 'T');
assert.equal(merged.length, 90);
assert.equal(merged[29].close, 100);
assert.equal(merged[30].close, 100.1, 'SQL observation wins in the overlap');
assert.throws(() => merge(range(0, 20, i => seedBar(i)), range(40, 90, i => row(i)), 'T'), /Gap/);
assert.throws(() => merge(range(0, 60, i => seedBar(i)), range(30, 90, i => row(i, 110)), 'T'), /disagree/);
assert.throws(() => merge(range(0, 60, i => seedBar(i)), [], 'T'), /Missing/);
assert.equal(completeYears([{ date: '2021-11-01' }, { date: '2021-12-31' }, { date: '2022-01-03' }, { date: '2022-12-30' }, { date: '2023-01-02' }, { date: '2023-06-01' }], 2023), 1, 'Partial years never count');

// Real committed seed: every registered instrument, ordered valid bars, no weekend FX sessions.
const seed = readSeed();
const keys = [...registry.fx, ...Object.keys(registry.cfd)];
assert.deepEqual(Object.keys(seed.instruments).sort(), [...keys].sort());
for (const key of keys) {
    const { bars } = seed.instruments[key];
    bars.forEach(([timestamp, open, high, low, close], i) => {
        assert.ok(i === 0 || timestamp > bars[i - 1][0], key);
        assert.ok(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close), key);
        if (registry.fx.includes(key)) assert.ok([0, 1, 2, 3, 4].includes(new Date(timestamp * 1000).getUTCDay()), 'FX session start ' + key);
    });
}
const last = Math.max(...keys.map(key => seed.instruments[key].bars.at(-1)[0]));
const rows = keys.flatMap(key => seed.instruments[key].bars.slice(-30).map(([timestamp, open, high, low, close]) => ({ key, interval: 'D1', timestamp, open, high, low, close })));
const bundle = build({ provider: 'Dukascopy', priceSide: 'BID', builtAt: new Date((last + 2 * DAY) * 1000).toISOString(), rows }, 'artifacts/dukascopy-daily-checks', seed);
assert.equal(bundle.entries.length, 51);
const connected = bundle.entries.filter(entry => entry.file);
assert.ok(connected.length >= 48);
assert.ok(connected.every(entry => entry.provider === 'Dukascopy' && entry.providerSymbol.startsWith('DUKASCOPY:') && entry.count > 1000));

// Quarantined provider errors never reach the outputs, and every listed session really exists in the seed.
const quarantine = require('./dukascopy-d1-quarantine.json').sessions;
const nyDate = timestamp => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(new Date((timestamp + DAY) * 1000));
for (const [key, dates] of Object.entries(quarantine)) {
    const published = new Set(JSON.parse(fs.readFileSync('artifacts/dukascopy-daily-checks/' + bundle.entries.find(entry => entry.assetKey === key).file)).prices.map(([date]) => date));
    const seeded = new Set(seed.instruments[key].bars.map(([timestamp]) => nyDate(timestamp)));
    assert.ok(dates.length && dates.every(date => seeded.has(date) && !published.has(date)), 'Quarantine ' + key);
}

// The Data view confirms availability only for the exact same inputs.
const daily = { observedAt: '2026-12-24T03:00:00Z', inputSha256: 'a', seedSha256: 'b' };
const report = { mode: 'live', published: true, status: 'ok', dukascopyDaily: daily, market: { received: 48 } };
assert.equal(ui.steps(report, { dukascopyDaily: daily }).at(-1).status, 'served');
assert.equal(ui.steps(report, { dukascopyDaily: { ...daily, inputSha256: 'x' } }).at(-1).status, 'unknown');
assert.equal(ui.steps(report, {}).at(-1).status, 'unknown');

const retired = fs.readFileSync('.github/workflow-archive/seasonality-update.yml', 'utf8');
assert.doesNotMatch(retired, /^\s+- cron:/m, 'The retired collector workflow must not be scheduled');
assert.match(fs.readFileSync('deploy/oracle/seasonality-job@daily.timer', 'utf8'), /^OnCalendar=/m);
console.log(`PASS: Dukascopy seed, SQL overlap, complete-year gate, ${connected.length} connected markets and exact publication provenance.`);
