// Research inputs only, kept in artifacts/ and never published: index membership, Yahoo OHLCV, SEC company facts.
// Every response is cached, so an interrupted run continues where it stopped.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const ROOT = process.env.STOCK_DATA || 'artifacts/stock-strategy';
// The daily run needs only today's members; the backtest needs every member since 2000.
const CURRENT = process.argv.includes('--current');
const SEC = { 'User-Agent': 'SeasonalityApp research client' }, WEB = { 'User-Agent': 'Mozilla/5.0' };
const INDEX = 'https://raw.githubusercontent.com/fja05680/sp500/master/';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function get(url, headers) {
    for (let attempt = 0; ; attempt++) {
        try {
            const response = await fetch(url, { headers, signal: AbortSignal.timeout(40000) });
            if (response.status === 404) return Buffer.from(await response.arrayBuffer());
            if (response.ok) return Buffer.from(await response.arrayBuffer());
            if (attempt >= 4) throw Error('HTTP ' + response.status + ' ' + url);
        } catch (error) { if (attempt >= 4) throw error; }
        await wait(2000 * 2 ** attempt);
    }
}
async function pool(items, size, work) {
    const queue = [...items], failed = [];
    await Promise.all(Array.from({ length: size }, async () => {
        while (queue.length) { const item = queue.shift(); try { await work(item); } catch (error) { failed.push([item, error.message]); } }
    }));
    return failed;
}
function csv(text) {
    return text.trim().split(/\r?\n/).map(line => [...line.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map(m => m[2] ?? m[1]).slice(0, -1));
}

async function prices(tickers) {
    return pool(tickers, 5, async ticker => {
        const file = path.join(ROOT, 'prices', ticker + '.json');
        if (fs.existsSync(file)) return;
        const symbol = ticker.replace('.', '-');
        let result, missing;
        for (let attempt = 0; !result?.timestamp && !missing; attempt++) {
            if (attempt >= 5) throw Error('No prices and no confirmation that the symbol is missing');
            if (attempt) await wait(3000 * attempt);
            const body = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=0&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=div%2Csplits`, WEB);
            const chart = JSON.parse(body).chart;
            result = chart.result?.[0];
            // Under load Yahoo can answer without prices. Only its explicit statement proves a delisted symbol.
            missing = chart.error?.code === 'Not Found' || (result && !result.meta.firstTradeDate) ? JSON.stringify(chart.error || 'no trade date') : null;
        }
        if (missing) { fs.writeFileSync(file, JSON.stringify({ ticker, missing, bars: [] })); return; }
        const q = result.indicators.quote[0], adjusted = result.indicators.adjclose?.[0].adjclose, today = new Date().toISOString().slice(0, 10);
        // Yahoo OHLC is split-adjusted; "adj" additionally reinvests dividends.
        const bars = result.timestamp.map((t, i) => [new Date((t + result.meta.gmtoffset) * 1000).toISOString().slice(0, 10), q.open[i], q.high[i], q.low[i], q.close[i], q.volume[i], adjusted?.[i]])
            .filter(b => b[0] < today && b.slice(1, 5).every(v => v > 0) && b[6] > 0);
        fs.writeFileSync(file, JSON.stringify({ ticker, name: result.meta.longName, splits: Object.values(result.events?.splits || {}).map(e => [new Date(e.date * 1000).toISOString().slice(0, 10), e.numerator / e.denominator]), bars }));
    });
}

async function facts(companies) {
    return pool(companies, 5, async ({ ticker, cik }) => {
        const file = path.join(ROOT, 'facts', ticker + '.json.gz');
        if (fs.existsSync(file)) return;
        const body = await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, '0')}.json`, SEC);
        if (body[0] !== 0x7b) throw Error('No SEC facts');
        fs.writeFileSync(file, zlib.gzipSync(body));
        await wait(300); // Well below the SEC limit of ten requests a second.
    });
}

async function main() {
    fs.mkdirSync(ROOT + '/prices', { recursive: true });
    fs.mkdirSync(ROOT + '/facts', { recursive: true });
    for (const [name, file] of [['S&P 500 Ticker Intervals.csv', 'intervals.csv'], ['S&P 500 Current Components.csv', 'current.csv']])
        if (!fs.existsSync(`${ROOT}/${file}`)) fs.writeFileSync(`${ROOT}/${file}`, await get(INDEX + encodeURIComponent(name), WEB));
    const intervals = csv(fs.readFileSync(ROOT + '/intervals.csv', 'utf8'));
    const past = [...new Set(intervals.slice(1).filter(([, , , end]) => !end || end >= '2000-01-01').map(([ticker]) => ticker))];
    const [header, ...rows] = csv(fs.readFileSync(ROOT + '/current.csv', 'utf8'));
    const column = name => header.findIndex(value => value.toLowerCase() === name.toLowerCase());
    const companies = rows.map(row => ({ ticker: row[column('Symbol')], cik: row[column('CIK')], sector: row[column('GICS Sector')] })).filter(c => /^\d+$/.test(c.cik));
    fs.writeFileSync(ROOT + '/companies.json', JSON.stringify(companies));
    const tickers = CURRENT ? companies.map(c => c.ticker) : past;
    const failed = await Promise.all([prices(['SPY', '^GSPC', ...tickers]), facts(companies)]);
    const available = tickers.filter(t => fs.existsSync(`${ROOT}/prices/${t}.json`) && fs.statSync(`${ROOT}/prices/${t}.json`).size > 1000);
    console.log(JSON.stringify({ tickers: tickers.length, withPrices: available.length, companies: companies.length, failed: failed.map(f => [f.length, ...f.slice(0, 5)]) }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
