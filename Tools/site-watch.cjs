// Fails when the public website is unreachable or its data stopped moving.
const origin = require('./site-origin.cjs'), HOUR = 3600000;
function problems(manifest, stocks, ledger, now = Date.now()) {
    const list = [], limit = (label, value, hours) => { const age = (now - Date.parse(value)) / HOUR; if (!(age <= hours)) list.push(`${label}: last update ${value || 'unknown'}`); };
    // Limits cover one missed run and, where nothing runs on weekends, the weekend.
    limit('Daily prices and analytics', manifest.stockSnapshotAt, 54);
    limit('Candles and paper trading', ledger, 80);
    limit('Stock strategies', stocks.builtAt, 80);
    limit('COT', manifest.cotSnapshotAt, 12 * 24);
    return list;
}
async function main() {
    const get = async path => { for (let attempt = 0; ; attempt++) try { const r = await fetch(origin + path, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw Error(path + ' HTTP ' + r.status); return await r.json(); } catch (error) { if (attempt >= 3) throw error; await new Promise(done => setTimeout(done, 20000)); } };
    const manifest = await get('/data/manifest.json'), stocks = await get('/data/stocks/latest.json'), zones = await get(manifest.zonePrices.path);
    const list = problems(manifest, stocks, zones.dukascopy?.observedAt || zones.h4?.live?.newestReceivedAt || zones.builtAt);
    if (list.length) throw Error('Stale website data\n' + list.join('\n'));
    console.log('Website data is current');
}
module.exports = { problems };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
