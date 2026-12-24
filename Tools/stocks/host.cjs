// Puts the last stock result into the static site. A problem here must never stop the rest of the site.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const LIVE = 'https://delightful-ground-010f3d910.5.azurestaticapps.net/data/stocks/latest.json';
const valid = text => { try { const r = JSON.parse(text); return r.schemaVersion === 1 && r.companies.length > 400 && Array.isArray(r.swing.waiting); } catch { return false; } };
async function main(site) {
    const target = path.join(site, 'data/stocks/latest.json'), folder = 'artifacts/stocks-download';
    let text = null, source = null;
    try {
        fs.rmSync(folder, { recursive: true, force: true });
        execFileSync('gh', ['release', 'download', 'stocks-data', '--pattern', 'stocks-latest.json', '--dir', folder], { stdio: 'ignore' });
        const candidate = fs.readFileSync(folder + '/stocks-latest.json', 'utf8');
        if (valid(candidate)) { text = candidate; source = 'release'; }
    } catch { /* fall back to the published copy */ }
    if (!text) try {
        const response = await fetch(LIVE, { signal: AbortSignal.timeout(30000) }), candidate = response.ok ? await response.text() : '';
        if (valid(candidate)) { text = candidate; source = 'published copy'; }
    } catch { /* the page explains missing data itself */ }
    if (text) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
    console.log(JSON.stringify({ stocks: source || 'unavailable' }));
}
module.exports = { valid };
if (require.main === module) main(process.argv[2]).catch(error => console.warn('Stock result skipped: ' + error.message));
