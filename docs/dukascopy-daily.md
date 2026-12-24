# Dukascopy daily analytics

`.github/workflows/dukascopy-daily.yml` is the only scheduled refresh of daily prices (Seasonality, Screener). It replaced the external TradingView collector, whose last batch arrived on 2026-10-24.

| Market | Source |
|---|---|
| Stocks, ETF, crypto | Yahoo → Azure SQL (`--update-once`) |
| 39 FX pairs | Dukascopy BID, NY17 sessions from 24 complete H1 bars |
| Commodities, NDX, SPX | Dukascopy BID CFD, native UTC daily bars |
| COT | last verified `Weekly COT refresh` snapshot |

**History.** `data/market-history/dukascopy-d1-v1.json.gz` is an immutable seed (pinned by SHA-256) with the full Dukascopy D1 history. Daily runs join it with the newest bars from Dukascopy SQL; SQL wins in the overlap, and a gap or disagreement stops the run. Histories of different providers are never spliced. An instrument needs five complete calendar years, otherwise it is shown as unavailable. Wheat and live cattle have no Dukascopy CFD.

**Known provider errors.** `Tools/dukascopy-d1-quarantine.json` lists sessions whose close contradicts the USD legs of the same day. They are left out, not corrected; the seasonal model already skips a year with a gap over seven days. Invalid OHLC bars (18 oil bars in 2011) and months Dukascopy never recorded are listed in the seed itself.

**Rebuilding the seed** (only when instruments change; raw responses are cached in `artifacts/`, `--through` is the first month not included):

```
python Tools/dukascopy-history-seed.py --through 2026-12
```

**Failure behaviour.** One failed Yahoo day keeps stored stock prices with a warning. AAPL older than four days or core FX/index bars older than six days fail the run (red, last good site retained), so prices cannot go stale silently.

**Rehearsal without SQL writes or publication:** put a Dukascopy export in `artifacts/dukascopy-sql/source.json` and run `node Tools/dukascopy-daily-run.cjs --rehearse`. In GitHub, dispatch the workflow with `publish` off.

`Morning analytics` (`seasonality-update.yml`) is retired: no schedule, and it refuses to publish over Dukascopy data.

## Kde jsou vygenerovaná data

Vygenerovaný web není v gitu. Leží jako neměnný balík ve vydání `generated-data` na GitHubu a git drží jen ukazatel `data/generated/site-release.json` s názvem a kontrolním součtem.

- `node Tools/generated-site.cjs --restore` stáhne a ověří aktuální balík do `data/generated/site` (složka je v `.gitignore`). Spusťte ho po klonování nebo po stažení nového masteru, pokud data potřebujete lokálně.
- Publikační běhy nejdřív nahrají nový balík a pak commitnou ukazatel. Když mezitím publikoval někdo jiný, push selže a web zůstane na poslední dobré verzi.
- Uchovává se 14 posledních balíků. Návrat k předchozí verzi: revert commitu s ukazatelem a spuštění „Publish verified static output“. Starší verze než 14 balíků zpět takto obnovit nejdou.
