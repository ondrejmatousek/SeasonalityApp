// How much of the real index could be priced at all. The missing part is mostly companies that failed or were bought.
const fs = require('node:fs');
const { ROOT, memberships, isMember, prices } = require('./data.cjs');
const members = memberships(), span = new Map([...members.keys()].map(t => { const b = prices(t)?.bars; return [t, b && [b[0][0], b.at(-1)[0]]]; })), out = {};
for (let year = 2001; year <= 2026; year++) {
    const date = year + '-06-15', all = [...members].filter(([, i]) => isMember(i, date)).map(([t]) => t);
    out[year] = Math.round(all.filter(t => span.get(t) && span.get(t)[0] <= date && span.get(t)[1] >= date).length / all.length * 100);
}
fs.writeFileSync(ROOT + '/coverage.json', JSON.stringify(out));
console.log('priced members %', JSON.stringify(out), 'AAPL', span.get('AAPL'));
