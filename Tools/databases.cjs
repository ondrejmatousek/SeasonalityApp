// The working databases are SQLite files kept as checksummed packages in the private store of the server (deploy/oracle/jobs/gh).
//   --restore <name...>  download the newest verified package into artifacts/databases
//   --save <name...>     check the file and upload it as a new package; older ones are kept as history
const fs = require('node:fs');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { execFileSync } = require('node:child_process');
const TAG = 'databases', FOLDER = 'artifacts/databases', KEEP = 14;
const TABLES = { prices: ['SeasonalityPrices'], cot: ['CotReports'], market: ['Bars', 'Collections', 'Revisions', 'PaperEvents'] };
const NAME = /^(prices|cot|market)-(\d{14})-([a-f0-9]{16})\.sqlite\.gz$/;
const check = (ok, message) => { if (!ok) throw Error(message); };
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function hash(file) {
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
    return digest.digest('hex');
}
// A file is accepted only when SQLite itself finds it intact.
function counts(name, file) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', name + ': damaged database');
        const result = Object.fromEntries(TABLES[name].map(table => [table, db.prepare(`SELECT COUNT(*) n FROM "${table}"`).get().n]));
        if (name === 'market') result.PaperRevision = db.prepare('SELECT MAX(Revision) n FROM PaperState').get().n || 0;
        return result;
    } finally { db.close(); }
}
// History only grows. A smaller table means a broken run, never a valid update.
function grown(name, before, after) {
    for (const [table, count] of Object.entries(before)) check(after[table] >= count, `${name}: ${table} shrank from ${count} to ${after[table]}`);
}
const newest = (names, name) => names.filter(item => NAME.exec(item)?.[1] === name).sort().at(-1) || null;
const obsolete = (names, name, keep = KEEP) => names.filter(item => NAME.exec(item)?.[1] === name).sort().reverse().slice(keep);
const published = () => JSON.parse(gh('release', 'view', TAG, '--json', 'assets')).assets.filter(asset => asset.state === 'uploaded').map(asset => asset.name);
async function pack(name, folder, now = new Date()) {
    const temporary = `${folder}/${name}.packing`;
    await pipeline(fs.createReadStream(`${folder}/${name}.sqlite`), zlib.createGzip({ level: 6 }), fs.createWriteStream(temporary));
    const asset = `${name}-${now.toISOString().replace(/\D/g, '').slice(0, 14)}-${(await hash(temporary)).slice(0, 16)}.sqlite.gz`;
    fs.renameSync(temporary, `${folder}/${asset}`);
    return asset;
}
async function unpack(asset, folder) {
    const [, name, , sha] = NAME.exec(asset) || [];
    check(name && (await hash(`${folder}/${asset}`)).startsWith(sha), 'Database package does not match its checksum');
    const temporary = `${folder}/${name}.unpacking`, target = `${folder}/${name}.sqlite`;
    await pipeline(fs.createReadStream(`${folder}/${asset}`), zlib.createGunzip(), fs.createWriteStream(temporary));
    const state = { asset, counts: counts(name, temporary) };
    fs.rmSync(target, { force: true });
    fs.renameSync(temporary, target);
    fs.writeFileSync(`${folder}/${name}.json`, JSON.stringify(state));
    return state;
}
async function restore(name) {
    fs.mkdirSync(FOLDER, { recursive: true });
    for (let attempt = 0; ; attempt++) {
        try {
            const asset = newest(published(), name);
            check(asset, name + ': no stored database');
            gh('release', 'download', TAG, '--pattern', asset, '--dir', FOLDER, '--clobber');
            const state = await unpack(asset, FOLDER);
            fs.rmSync(`${FOLDER}/${asset}`);
            return state;
        } catch (error) { if (attempt >= 3) throw error; await sleep(3000 * (attempt + 1)); }
    }
}
async function save(name) {
    const before = JSON.parse(fs.readFileSync(`${FOLDER}/${name}.json`, 'utf8')), after = counts(name, `${FOLDER}/${name}.sqlite`);
    grown(name, before.counts, after);
    // Another run stored a newer version meanwhile: stop instead of silently losing it.
    check(newest(published(), name) === before.asset, name + ': stored database changed during this run');
    const asset = await pack(name, FOLDER);
    gh('release', 'upload', TAG, `${FOLDER}/${asset}`);
    fs.rmSync(`${FOLDER}/${asset}`);
    fs.writeFileSync(`${FOLDER}/${name}.json`, JSON.stringify({ asset, counts: after }));
    try { for (const old of obsolete(published(), name)) gh('release', 'delete-asset', TAG, old, '--yes'); }
    catch (error) { console.warn('Old database packages were not deleted: ' + error.message); }
    return { asset, counts: after };
}
module.exports = { counts, grown, newest, obsolete, pack, unpack };
if (require.main === module) (async () => {
    const work = { '--restore': restore, '--save': save }[process.argv[2]], names = process.argv.slice(3);
    // The repository is public: outside the server "gh" would send the databases to GitHub.
    check(process.env.SEASONALITY_STORE, 'Databases are available only on the server');
    check(work && names.length && names.every(name => TABLES[name]), 'Expected --restore or --save and database names');
    for (const name of names) console.log(name, JSON.stringify(await work(name)));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
