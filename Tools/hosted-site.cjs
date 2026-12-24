// Publishes the finished, fully checked website as a package. The Oracle server polls it, so no server key is stored in GitHub.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { pack, obsolete } = require('./generated-site.cjs');
const TAG = 'hosted-site', KEEP = 5, WORK = 'artifacts/hosted-site';
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
function publish(site) {
    for (const page of ['index.html', 'runs', 'stocks', 'paper-trading', 'backtesting', 'strategy-lab', 'daily-outlook'])
        if (!fs.existsSync(`${site}/${page}`)) throw Error('Missing page ' + page);
    fs.rmSync(WORK, { recursive: true, force: true });
    const pointer = { ...pack(site, WORK), tag: TAG, commit: process.env.GITHUB_SHA || null };
    fs.writeFileSync(WORK + '/latest.json', JSON.stringify(pointer, null, 2) + '\n');
    try { gh('release', 'view', TAG, '--json', 'tagName'); }
    catch { gh('release', 'create', TAG, '--prerelease', '--title', 'Hosted website', '--notes', 'Finished website packages. The server reads latest.json and downloads the package it names.'); }
    // The package must exist before latest.json names it.
    gh('release', 'upload', TAG, `${WORK}/${pointer.asset}`);
    gh('release', 'upload', TAG, WORK + '/latest.json', '--clobber');
    const names = JSON.parse(gh('release', 'view', TAG, '--json', 'assets')).assets.map(asset => asset.name);
    for (const name of obsolete(names, pointer.asset, KEEP)) try { gh('release', 'delete-asset', TAG, name, '--yes'); } catch (error) { console.warn(error.message); }
    console.log(JSON.stringify({ asset: pointer.asset, bytes: pointer.bytes }));
}
publish(process.argv[2]);
