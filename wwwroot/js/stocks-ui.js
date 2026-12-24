(() => {
    'use strict';
    const root = document.getElementById('stocks');
    if (!root) return;
    const by = id => document.getElementById('stocks-' + id), PAGE = 25;
    const el = (tag, text, className) => { const node = document.createElement(tag); if (text != null) node.textContent = String(text); if (className) node.className = className; return node; };
    const price = v => Number.isFinite(v) ? new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v) + ' $' : '—';
    const range = z => price(z.lower).replace(' $', '') + ' – ' + price(z.upper);
    const percent = (v, digits = 1) => Number.isFinite(v) ? new Intl.NumberFormat('cs-CZ', { style: 'percent', maximumFractionDigits: digits, signDisplay: 'exceptZero' }).format(v) : '—';
    const score = v => Number.isFinite(v) ? Math.round(v * 100) + ' %' : '—';
    const date = v => v ? new Date(v.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('cs-CZ', { timeZone: 'UTC' }) : '—';
    const reasons = { stop: 'Stop', gap: 'Otevření pod stopem', target: 'Cíl 3R', time: 'Časový limit' };
    const shown = { waiting: PAGE, trades: PAGE, ranking: PAGE }, order = { key: 'score', down: true };
    let data, names, chart;

    const firm = ticker => { const cell = el('td'), known = names.get(ticker); cell.append(el('strong', ticker)); if (known) cell.append(el('small', known.name)); return cell; };
    const signed = (v, text = percent(v)) => el('td', text, v > 0 ? 'stocks-up' : v < 0 ? 'stocks-down' : '');
    const card = (label, value, note) => { const node = el('article'); node.append(el('span', label), el('strong', value), el('small', note)); return node; };
    const matches = ticker => {
        const known = names.get(ticker), text = by('search').value.trim().toLocaleLowerCase('cs'), sector = by('sector').value;
        return (!sector || known?.sector === sector) && (!text || ticker.toLowerCase().includes(text) || (known?.name || '').toLowerCase().includes(text));
    };
    function rows(table, items, make, empty) {
        const body = by(table).tBodies[0], columns = by(table).tHead.rows[0].cells.length;
        body.replaceChildren(...items.slice(0, shown[table]).map(make));
        if (!items.length) { const row = el('tr'), cell = el('td', empty); cell.colSpan = columns; row.append(cell); body.append(row); }
        root.querySelector(`.stocks-more[data-table="${table}"]`).hidden = items.length <= shown[table];
    }
    const chartCell = (ticker, zone, text) => {
        const cell = el('td');
        if (data.charts[ticker]?.length) { const button = el('button', 'Graf'); button.type = 'button'; button.setAttribute('aria-label', 'Graf ' + ticker); button.addEventListener('click', () => open(ticker, zone, text)); cell.append(button); }
        return cell;
    };
    function render() {
        const { swing, long, market } = data, done = swing.closed, average = done.length ? done.reduce((s, t) => s + t.r, 0) / done.length : null;
        const paired = done.filter(t => Number.isFinite(t.control?.r)), other = paired.length ? paired.reduce((s, t) => s + t.control.r, 0) / paired.length : null;
        const r = v => v === null ? '—' : new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2, signDisplay: 'exceptZero' }).format(v) + ' R';
        const running = swing.open.filter(t => !t.exitDate).length, started = long.periods.some(p => p.from);
        by('summary').replaceChildren(
            card('Čekající zóny', swing.waiting.length, 'firmy se skóre aspoň 60 %'),
            card('Swing nanečisto', `${running} / ${done.length}`, 'otevřené / uzavřené obchody'),
            card('Průměr na obchod', r(average), done.length ? 'kontrolní firmy ' + r(other) : 'zatím žádný uzavřený obchod'),
            card('Portfolio nanečisto', started ? percent(long.value - 1) : '—', started ? 'index ' + percent(long.market - 1) : 'čeká na první nákup'));
        by('market').textContent = market.above
            ? 'S&P 500 je nad 200denním průměrem, nové swingové nákupy jsou povolené.'
            : 'S&P 500 je pod 200denním průměrem. Podle pravidel se teď nové swingové obchody neotevírají, zóny jen sledujeme.';
        rows('waiting', swing.waiting.filter(o => matches(o.ticker)), o => {
            const row = el('tr');
            row.append(firm(o.ticker), el('td', price(o.close)), el('td', percent(-o.distance / (1 + o.distance))), el('td', range(o)), el('td', price(o.stop)), el('td', price(o.target)), el('td', o.trend ? 'Roste' : 'Klesá'),
                chartCell(o.ticker, o, `Zóna ${range(o)}, potvrzená ${date(o.confirmedAt)}. Cena ${price(o.close)}.`));
            return row;
        }, 'Žádná čekající zóna neodpovídá výběru.');
        const trades = [...swing.open, ...[...done].reverse()].filter(t => matches(t.ticker));
        rows('trades', trades, t => {
            const row = el('tr'), state = t.exitDate ? `${reasons[t.reason]} ${date(t.exitDate)}` : t.waitingForData ? 'Čeká na data' : 'Otevřený';
            const result = t.exitDate ? signed(t.result, `${percent(t.result)} (${r(t.r)})`) : signed(null, t.close ? 'cena ' + price(t.close) : '—');
            row.append(firm(t.ticker), el('td', date(t.entryDate)), el('td', price(t.entry)), el('td', price(t.stop) + ' / ' + price(t.target)), el('td', state), result,
                el('td', t.control ? t.control.ticker + (t.control.exitDate ? ` ${percent(t.control.result)}` : ' otevřený') : '—'), el('td', percent(t.market)),
                chartCell(t.ticker, t.zone, `Vstup ${price(t.entry)} dne ${date(t.entryDate)}, stop ${price(t.stop)}, cíl ${price(t.target)}.`));
            return row;
        }, 'Zatím žádný obchod. Otevře se, až se cena vrátí do zóny a index bude nad 200denním průměrem.');
        const now = long.periods.at(-1);
        by('long').textContent = !now ? 'Portfolio zatím není sestavené.' : `Výběr z ${date(now.decidedOn)}: ${now.holdings.length} z 20 míst, zbytek drží index. ` + (now.from ? `Nakoupeno za zavírací cenu ${date(now.from)}.` : 'Nakoupí se za zavírací cenu další obchodní den.');
        by('holdings').replaceChildren(...(now?.holdings || []).map(t => { const node = el('span'); node.append(el('strong', t), document.createTextNode(' ' + (names.get(t)?.name || ''))); return node; }));
        const sign = order.down ? -1 : 1, value = c => c[order.key], list = data.companies.filter(c => matches(c.ticker)).sort((a, b) => {
            const x = value(a), y = value(b);
            if (x == null || y == null) return (x == null) - (y == null);
            return sign * (typeof x === 'string' ? x.localeCompare(y) : x - y);
        });
        rows('ranking', list, c => {
            const row = el('tr'), gap = Number.isFinite(c.discount) && c.discount > 0 ? 1 / c.discount - 1 : null;
            row.append(firm(c.ticker), el('td', c.sector), el('td', score(c.score)), el('td', score(c.quality)), el('td', score(c.growth)),
                el('td', gap === null ? '—' : Math.abs(gap) < 0.005 ? 'Jako obvykle' : gap < 0 ? `O ${Math.round(-gap * 100)} % levnější` : `O ${Math.round(gap * 100)} % dražší`, gap < 0 ? 'stocks-up' : ''), signed(c.momentum));
            return row;
        }, 'Žádná firma neodpovídá výběru.');
        for (const button of root.querySelectorAll('[data-sort]')) {
            const active = button.dataset.sort === order.key;
            button.closest('th').setAttribute('aria-sort', active ? (order.down ? 'descending' : 'ascending') : 'none');
            button.dataset.label ??= button.textContent;
            button.textContent = button.dataset.label + (active ? (order.down ? ' ↓' : ' ↑') : ' ↕');
        }
    }
    function open(ticker, zone, text) {
        by('title').textContent = ticker + ' · ' + (names.get(ticker)?.name || '');
        by('meta').textContent = text;
        by('modal').showModal();
        chart?.destroy();
        const weekly = data.charts[ticker].map(([day, open, high, low, close]) => ({ date: day, open, high, low, close }));
        try {
            chart = window.ZonePriceChart.create(by('chart'), by('tip'), { price: { weekly, bars: weekly, latestClose: weekly.at(-1).close, provider: 'Yahoo', symbol: ticker }, zone: { ...zone, type: 'demand', timeframe: 'W1' }, resolution: 'W1' });
        } catch (error) { by('meta').textContent += ' Graf se nepodařilo zobrazit: ' + error.message; }
    }
    by('close').addEventListener('click', () => by('modal').close());
    by('modal').addEventListener('close', () => { chart?.destroy(); chart = null; });
    by('search').addEventListener('input', render);
    by('sector').addEventListener('change', render);
    root.addEventListener('click', event => {
        const more = event.target.closest('.stocks-more'), sort = event.target.closest('[data-sort]');
        if (more) { shown[more.dataset.table] += 50; render(); }
        if (sort) { order.down = order.key === sort.dataset.sort ? !order.down : sort.dataset.sort !== 'ticker'; order.key = sort.dataset.sort; render(); }
    });
    (async () => {
        try {
            const response = await fetch('/data/stocks/latest.json', { cache: 'no-cache' });
            if (!response.ok) throw Error('HTTP ' + response.status);
            data = await response.json();
            names = new Map(data.companies.map(c => [c.ticker, c]));
            by('sector').append(...[...new Set(data.companies.map(c => c.sector))].sort().map(name => { const option = el('option', name); option.value = name; return option; }));
            const age = Math.floor((Date.now() - Date.parse(data.lastSession + 'T00:00:00Z')) / 86400000);
            by('status').textContent = `Ceny do ${date(data.lastSession)}, účetní pohled ke ${date(data.quarter)}. Seřazeno ${data.coverage.scored} z ${data.coverage.companies} firem.` + (age > 5 ? ` Pozor, data jsou ${age} dní stará, denní běh se zřejmě zastavil.` : '');
            by('body').hidden = false;
            render();
        } catch (error) { by('status').textContent = 'Data akcií teď nejsou dostupná (' + error.message + '). Ostatní části aplikace fungují dál.'; }
    })();
})();
