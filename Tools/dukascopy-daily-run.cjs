// Daily Seasonality/Screener refresh: Yahoo stocks -> SQL, Dukascopy FX/CFD, no external collector.
//   --build    refresh, calculate and verify in artifacts/ (needs SQL)
//   --rehearse same calculation over the committed stock snapshot, no SQL and never publishable
//   --publish  commit a verified build
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const health = require('./daily-health.cjs');
const { apply, saveManifest } = require('./apply-market-sources.cjs');
const { build: buildBundle } = require('./dukascopy-daily-bundle.cjs');
const { overlay } = require('./dukascopy-zone-snapshot.cjs');

const SITE = 'artifacts/dukascopy-daily-site', COMMITTED = 'data/generated/site', BUNDLE = 'artifacts/dukascopy-daily';
const HEALTH = 'artifacts/daily-health', SOURCE = 'artifacts/dukascopy-sql/source.json', AUDIT = 'artifacts/stock-refresh/latest.json';
const APP = 'bin/Release/net10.0/SeasonalityApp.dll';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = (command, args, env = {}) => execFileSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } });
const node = (script, ...args) => run(process.execPath, [script, ...args]);

function build({ rehearse = false, now = new Date() } = {}) {
    const h = health.create(now);
    h.mode = rehearse ? 'safe-rehearsal' : 'live';
    h.eligibleForPublication = false;
    const stage = (key, work) => {
        h[key].status = 'running';
        try { const value = work(); h[key].status = 'ok'; return value; } catch (error) { h[key].status = 'failed'; throw error; }
    };
    try {
        assert.ok(!fs.existsSync(SITE), 'Use a new staging directory');
        const source = read(SOURCE), previous = read(COMMITTED + '/data/manifest.json');
        const bundle = stage('market', () => buildBundle(source, BUNDLE));
        h.marketDailyFetchedAt = source.builtAt;
        h.market = { status: 'ok', received: bundle.entries.filter(entry => entry.file).length, inserted: null, duplicates: null, failed: 0, failedSymbols: [], inputSha256: bundle.ingestion.inputSha256 };
        if (rehearse) {
            h.stocks.status = 'snapshot-only';
            fs.cpSync(COMMITTED, SITE, { recursive: true });
            fs.cpSync('wwwroot', SITE, { recursive: true });
        } else {
            // One bad Yahoo day must not hold back currencies; checkOutputs still refuses stocks older than four days.
            try {
                run('dotnet', [APP, '--update-once', '--stock-refresh-report', AUDIT]);
                const audit = read(AUDIT);
                h.stocks.refresh = audit;
                const warnings = health.stockRefreshAudit(audit);
                h.stocks.status = warnings.length ? 'warning' : 'ok';
                h.warnings.push(...warnings);
            } catch (error) {
                h.stocks.status = 'warning';
                h.warnings.push('Yahoo stock refresh failed, last stored prices kept: ' + error.message);
            }
            run('dotnet', [APP, '--export-static', '--output', SITE], { StaticExport__VerifiedCotSite: COMMITTED, MarketData__BundlePath: BUNDLE + '/manifest.json' });
        }
        h.cot.status = 'snapshot-only';
        const manifest = read(SITE + '/data/manifest.json');
        const exportedAt = rehearse ? now.toISOString() : manifest.exportedAt;
        if (!rehearse) manifest.stockSnapshotAt = manifest.sourceSnapshotAt = exportedAt;
        delete manifest.marketDailySql;
        manifest.cotRefresh = previous.cotRefresh;
        manifest.dukascopyDaily = h.dukascopyDaily = { observedAt: source.builtAt, inputSha256: bundle.ingestion.inputSha256, seedSha256: bundle.seedSha256 };
        // The zone overlay needs the last published zone snapshot as its base.
        manifest.zonePrices = previous.zonePrices;
        fs.mkdirSync(SITE + '/data/screener', { recursive: true });
        fs.copyFileSync(COMMITTED + previous.zonePrices.path, SITE + previous.zonePrices.path);
        saveManifest(SITE, manifest);
        stage('seasonality', () => { apply(SITE, BUNDLE + '/manifest.json', { evaluationAt: exportedAt }); node('Tools/build-screener.cjs', SITE); });
        stage('scoring', () => node('Tools/build-opportunities.cjs', SITE));
        stage('zonePrices', () => overlay(SITE, source));
        stage('staticExport', () => {
            node('Tools/v3-live-tracking.cjs', SITE, 'artifacts/v3-live-ledger/ledger.json');
            // Current clock: the Yahoo refresh takes over ten minutes, so the export is newer than the run start.
            if (!rehearse) health.checkOutputs(SITE, h);
            node('Tools/raw-seasonality-checks.cjs', SITE);
            node('Tools/zone-prices-checks.cjs', SITE);
            node('Tools/prune-static-output.cjs', SITE, SITE + '-unpublished');
            node('Tools/static-site-checks.cjs', SITE);
        });
        h.eligibleForPublication = !rehearse;
    } catch (error) {
        h.errors.push(error.message);
    }
    health.finish(h);
    health.write(rehearse ? 'artifacts/dukascopy-daily-rehearsal' : HEALTH, h);
    const summary = health.summary(h);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    console.log(summary);
    return h;
}

function publish() {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const h = read(HEALTH + '/latest.json'), candidate = read(SITE + '/data/manifest.json');
    assert.ok(h.mode === 'live' && h.eligibleForPublication && h.status !== 'failed', 'Health gate refused publication');
    assert.deepEqual(candidate.dukascopyDaily, h.dukascopyDaily, 'Candidate does not belong to this run');
    assert.ok(!git('diff', '--cached', '--name-only'), 'Refusing pre-existing staged edits');
    assert.ok(require('./publish-morning-data.cjs').publish({ site: SITE, state: null }).published, 'Publication refused');
    const store = require('./generated-site.cjs');
    store.save();
    git('config', 'user.name', 'seasonality-data-bot');
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
    git('add', store.POINTER);
    git('add', '-f', HEALTH);
    git('commit', '-m', 'Publish verified Dukascopy daily analytics');
    // A competing writer causes a rejection, never a force push of older output.
    git('push', 'origin', 'HEAD:master');
    store.pruneQuietly();
    console.log(JSON.stringify({ published: true, commit: git('rev-parse', 'HEAD') }));
}

module.exports = { build };
if (require.main === module) {
    const mode = process.argv[2];
    if (mode === '--publish') publish();
    else if (mode === '--build' || mode === '--rehearse') { if (build({ rehearse: mode === '--rehearse' }).status === 'failed') process.exitCode = 1; }
    else throw Error('Expected --build, --rehearse or --publish');
}
