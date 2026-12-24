"""One-time collection of the full Dukascopy BID D1 history into a committed, hashed seed.

Decoding, NY17 sessions and completeness rules are imported from the live collector, so seed and SQL bars
share one contract. Raw responses stay in artifacts/ and are reused when the script is restarted.
"""
import argparse
import concurrent.futures
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import pathlib
import time

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('dukascopy_collect', HERE / 'dukascopy-collect.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)


def published(root, key, label):
    """Dukascopy answers HTTP 200 with zero rows for early months it never recorded. That is a gap, not an error."""
    body = (root / 'raw' / key / f'{label}.json').read_bytes()
    return body if json.loads(body)['times'] else None


def collect(call, root, key, period, label, now, *extra):
    try:
        return retry(call, root, key, period, now, *extra)
    except (TypeError, ValueError):
        if published(root, key, label) is not None:
            raise
        return None


def retry(call, *args):
    for attempt in range(6):
        try:
            return call(*args)
        except (OSError, TimeoutError):  # HTTP and transport failures only; invalid prices are never retried.
            if attempt == 5:
                raise
            time.sleep(5 * (attempt + 1))


def months(first, end):
    year, month = first
    while (year, month) < end:
        yield year, month
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)


def build(root, through, workers):
    now = dt.datetime.now(source.UTC)
    end = tuple(int(part) for part in through.split('-'))
    if end > (now.year, now.month):
        raise ValueError('Seed may contain completed months only')
    cutoff = dt.datetime(end[0], end[1], 1, tzinfo=source.UTC).timestamp()
    instruments = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for key in source.CODES:
            invalid = []
            first = dt.datetime.fromisoformat(source.REGISTRY['historyStart'][key].replace('Z', '+00:00'))
            if key in source.FX:
                rows = {}
                periods = [(month, f'{month[0]}-{month[1]:02d}') for month in months((first.year, first.month), end)]
                results = list(pool.map(lambda p: collect(source.fetch, root, key, p[0], p[1], now), periods))
                evidence = [item for item in results if item]
                for item in evidence:
                    rows.update((row['timestamp'], row) for row in item['rows'])
                result = source.aggregate([rows[t] for t in sorted(rows)], now)
                daily, excluded, rule = result['daily'], result['exclusions']['daily'], source.RULE
            else:
                periods = [(year, f'daily-{year}') for year in range(first.year, end[0] + 1)]
                results = list(pool.map(lambda p: collect(source.fetch_daily, root, key, p[0], p[1], now, invalid), periods))
                evidence = [item for item in results if item]
                daily, excluded, rule = [row for item in evidence for row in item['rows']], [], 'dukascopy-provider-utc-d1-v1'
            missing = [label for (_, label), item in zip(periods, results) if not item]
            daily = [bar for bar in daily if bar['endTimestamp'] <= cutoff]
            digest = hashlib.sha256(''.join(item['sha256'] for item in evidence).encode()).hexdigest()
            instruments[key] = dict(rule=rule, sources=len(evidence), sourcesSha256=digest, missing=missing, invalid=sorted(invalid),
                                    excluded=[[gap['timestamp'], gap['received']] for gap in excluded if gap['timestamp'] < cutoff],
                                    bars=[[bar[name] for name in ('timestamp', 'open', 'high', 'low', 'close')] for bar in daily])
            print(json.dumps(dict(key=key, bars=len(daily), excluded=len(instruments[key]['excluded']), missing=missing, invalid=len(invalid), first=daily[0]['date'], last=daily[-1]['date'])), flush=True)
    return dict(schemaVersion=1, provider='Dukascopy', priceSide='BID', through=through, collectedAt=source.stamp(now), instruments=instruments)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--raw', default='artifacts/dukascopy-history')
    parser.add_argument('--output', default='data/market-history/dukascopy-d1-v1.json.gz')
    parser.add_argument('--through', required=True, help='First month NOT included, YYYY-MM')
    parser.add_argument('--workers', type=int, default=8)
    args = parser.parse_args()
    body = gzip.compress(json.dumps(build(pathlib.Path(args.raw).resolve(), args.through, args.workers), separators=(',', ':'), allow_nan=False).encode(), 9, mtime=0)
    target = pathlib.Path(args.output)
    target.write_bytes(body)
    pathlib.Path(str(target) + '.sha256').write_text(hashlib.sha256(body).hexdigest() + '\n', encoding='ascii')
    print(json.dumps(dict(output=str(target), bytes=len(body))))
