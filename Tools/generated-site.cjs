// The verified static output lives in GitHub release "generated-data"; git keeps only a pointer with its checksum.
//   --restore  download the bytes named by the pointer into data/generated/site
//   --save     upload data/generated/site as a new immutable package and move the pointer
//   --prune    delete packages beyond the newest KEEP, never the one the pointer names
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const TAG = 'generated-data', KEEP = 14, SITE = 'data/generated/site', POINTER = 'data/generated/site-release.json', WORK = 'artifacts/generated-site';
const NAME = /^site-\d{14}-[a-f0-9]{12}\.tar\.gz$/;
const check = (ok, message) => { if (!ok) throw Error(message); };
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
// Relative paths keep the drive letter away from GNU tar on Windows.
const tar = (...args) => execFileSync('tar', args, { stdio: ['ignore', 'inherit', 'inherit'] });

function readPointer(file = POINTER) {
    const pointer = JSON.parse(fs.readFileSync(file, 'utf8'));
    check(pointer.schemaVersion === 1 && pointer.tag === TAG && NAME.test(pointer.asset) && /^[a-f0-9]{64}$/.test(pointer.sha256) && /^[a-f0-9]{64}$/.test(pointer.manifestSha256), 'Invalid site pointer');
    check(pointer.asset.includes(pointer.sha256.slice(0, 12)), 'Site pointer name and checksum differ');
    return pointer;
}
function pack(site, folder, now = new Date()) {
    check(fs.existsSync(path.join(site, 'data/manifest.json')), 'Refusing to pack a site without a manifest');
    fs.mkdirSync(folder, { recursive: true });
    const temporary = path.posix.join(folder, 'packing.tar.gz');
    tar('-czf', temporary, '-C', path.posix.dirname(site), path.posix.basename(site));
    const sha256 = hash(temporary), asset = `site-${now.toISOString().replace(/\D/g, '').slice(0, 14)}-${sha256.slice(0, 12)}.tar.gz`;
    fs.renameSync(temporary, path.join(folder, asset));
    return { schemaVersion: 1, tag: TAG, asset, sha256, bytes: fs.statSync(path.join(folder, asset)).size, manifestSha256: hash(path.join(site, 'data/manifest.json')), createdAt: now.toISOString() };
}
// Everything is verified in a separate folder before the current site is replaced.
function unpack(pointer, folder, site) {
    const file = path.posix.join(folder, pointer.asset), staging = path.posix.join(folder, 'unpacked');
    check(hash(file) === pointer.sha256, 'Downloaded site package does not match its checksum');
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    tar('-xzf', file, '-C', staging);
    check(hash(path.join(staging, 'site/data/manifest.json')) === pointer.manifestSha256, 'Unpacked manifest does not match the pointer');
    fs.rmSync(site, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(site), { recursive: true });
    fs.renameSync(path.join(staging, 'site'), site);
}
function restore() {
    const pointer = readPointer(), manifest = SITE + '/data/manifest.json';
    if (fs.existsSync(manifest) && hash(manifest) === pointer.manifestSha256) return { restored: false, asset: pointer.asset };
    fs.rmSync(WORK, { recursive: true, force: true });
    for (let attempt = 0; ; attempt++) {
        try { gh('release', 'download', TAG, '--pattern', pointer.asset, '--dir', WORK, '--clobber'); break; }
        catch (error) { if (attempt >= 3) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000 * (attempt + 1)); }
    }
    unpack(pointer, WORK, SITE);
    fs.rmSync(WORK, { recursive: true, force: true });
    return { restored: true, asset: pointer.asset };
}
// Upload first, commit the pointer afterwards: a rejected push leaves only an unused package.
function save() {
    fs.rmSync(WORK, { recursive: true, force: true });
    const pointer = pack(SITE, WORK);
    try { gh('release', 'view', TAG, '--json', 'tagName'); }
    catch { gh('release', 'create', TAG, '--prerelease', '--title', 'Generated site data', '--notes', 'Verified generated data for the static site. Written by workflows; data/generated/site-release.json names the current package.'); }
    gh('release', 'upload', TAG, WORK + '/' + pointer.asset);
    fs.writeFileSync(POINTER, JSON.stringify(pointer, null, 2) + '\n');
    fs.rmSync(WORK, { recursive: true, force: true });
    return pointer;
}
const obsolete = (names, current, keep = KEEP) => names.filter(name => NAME.test(name)).sort().reverse().slice(keep).filter(name => name !== current);
function prune() {
    const names = JSON.parse(gh('release', 'view', TAG, '--json', 'assets')).assets.map(asset => asset.name), old = obsolete(names, readPointer().asset);
    for (const name of old) gh('release', 'delete-asset', TAG, name, '--yes');
    return { deleted: old.length };
}
// Cleaning up must never turn a finished publication into a failure.
function pruneQuietly() { try { return prune(); } catch (error) { console.warn('Old site packages were not deleted: ' + error.message); } }
module.exports = { POINTER, SITE, readPointer, pack, unpack, obsolete, restore, save, pruneQuietly };
if (require.main === module) {
    const work = { '--restore': restore, '--save': save, '--prune': prune }[process.argv[2]];
    if (!work) throw Error('Expected --restore, --save or --prune');
    console.log(JSON.stringify(work()));
}
