const fs = require('node:fs'), assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const D = require('./databases.cjs'), folder = 'artifacts/databases-checks';
(async () => {
    fs.rmSync(folder, { recursive: true, force: true }); fs.mkdirSync(folder, { recursive: true });
    const db = new DatabaseSync(folder + '/cot.sqlite');
    db.exec("CREATE TABLE CotReports(ContractCode TEXT); INSERT INTO CotReports VALUES('a'),('b')"); db.close();
    const asset = await D.pack('cot', folder, new Date('2026-12-26T10:00:00Z'));
    assert.match(asset, /^cot-20261226100000-[a-f0-9]{16}\.sqlite\.gz$/);
    fs.rmSync(folder + '/cot.sqlite');
    assert.deepEqual((await D.unpack(asset, folder)).counts, { CotReports: 2 });
    fs.appendFileSync(`${folder}/${asset}`, 'x');
    await assert.rejects(D.unpack(asset, folder), /checksum/);
    assert.deepEqual(D.counts('cot', folder + '/cot.sqlite'), { CotReports: 2 }, 'A damaged download keeps the current file');
    assert.throws(() => D.grown('cot', { CotReports: 3 }, { CotReports: 2 }), /shrank/);
    D.grown('cot', { CotReports: 2 }, { CotReports: 2 });
    const names = ['cot-20261226100000-aaaaaaaaaaaaaaaa.sqlite.gz', 'cot-20261225100000-ffffffffffffffff.sqlite.gz', 'market-20261227100000-aaaaaaaaaaaaaaaa.sqlite.gz', 'other.txt'];
    assert.equal(D.newest(names, 'cot'), names[0]); assert.equal(D.newest(names, 'prices'), null);
    assert.deepEqual(D.obsolete(names, 'cot', 1), [names[1]]);
    const job = fs.readFileSync('deploy/oracle/jobs/job.sh', 'utf8'), part = name => job.split(`\n${name}() {`)[1].split('\n}\n')[0];
    for (const [name, database] of [['daily', 'prices'], ['collect', 'market'], ['cot', 'cot']]) {
        const steps = part(name), saved = steps.indexOf('--save ' + database);
        assert.ok(steps.includes('--restore ' + database) && saved > steps.indexOf('published || return 0'), name + ' must store its database only when publishing');
    }
    for (const file of fs.readdirSync('.github/workflows')) assert.doesNotMatch(fs.readFileSync('.github/workflows/' + file, 'utf8'), /databases\.cjs --|SQL_CONNECTION|azure/i, file + ' must not touch databases or Azure');
    console.log('PASS: database package round trip, damaged download, shrinking history, newest/retention and job wiring');
})().catch(error => { console.error(error); process.exitCode = 1; });
