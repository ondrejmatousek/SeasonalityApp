#!/bin/bash
# One scheduled calculation: collect | daily | cot | stocks | host. Jobs never overlap and always start from a clean copy.
set -euo pipefail
JOB=${1:?job name}
STATE=/state; export SEASONALITY_STORE=$STATE/releases
KEPT=$STATE/artifacts
exec 9>"$STATE/lock"; flock -w 7200 9
WORK=$(mktemp -d /work/$JOB.XXXXXX); trap 'rm -rf "$WORK"' EXIT
export GIT_AUTHOR_NAME=seasonality-data-bot GIT_COMMITTER_NAME=seasonality-data-bot GIT_AUTHOR_EMAIL=bot@localhost GIT_COMMITTER_EMAIL=bot@localhost

# Code comes from GitHub (read only); results are committed to the private repository on this server.
git -C "$STATE/repository.git" fetch -q "${UPSTREAM:-https://github.com/ondrejmatousek/SeasonalityApp.git}" "+${UPSTREAM_REF:-master}:refs/upstream/code" || echo 'WARNING: GitHub unavailable, using the last known code'
git clone -q --shared --branch master "$STATE/repository.git" "$WORK/app"; cd "$WORK/app"
CODE=$(git -C "$STATE/repository.git" rev-parse refs/upstream/code)
if [ "$JOB" = host ] && [ "${IF_CHANGED:-}" = true ] && [ "$(cat "$STATE/hosted-code" 2>/dev/null)" = "$CODE" ]; then echo "website already uses $CODE"; exit 0; fi
git merge -q --no-edit "$CODE"
export SOURCE_COMMIT=$(git rev-parse HEAD) GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_OUTPUT=$WORK/output; : > "$GITHUB_OUTPUT"
DB=artifacts/databases; MARKET="--database $DB/market.sqlite"
build() { for p in "$@"; do dotnet build "$p" -c Release -v q --nologo -clp:ErrorsOnly; done; }
tool() { local t=$1; shift; dotnet "Tools/$t/bin/Release/net10.0/$t.dll" "$@"; }
keep() { mkdir -p "$KEPT/$1"; cp -R "$2"/. "$KEPT/$1/"; }
published() { [ "${PUBLISH:-true}" = true ]; }

collect() {
  python3 Tools/dukascopy-collect-checks.py
  node Tools/dukascopy-session-date-checks.cjs
  node Tools/databases-checks.cjs
  python3 Tools/dukascopy-collect.py --months "${MONTHS:-4}"
  build Tools/DukascopyImport/DukascopyImport.csproj Tools/PaperTradeStore/PaperTradeStore.csproj
  tool DukascopyImport --self-test
  node Tools/databases.cjs --restore market
  tool DukascopyImport $MARKET --import --input artifacts/dukascopy --export --output artifacts/dukascopy-sql/source.json
  node Tools/generated-site.cjs --restore
  local site=artifacts/dukascopy-paper-site
  node -e "const fs=require('fs'),path=require('path'),src='data/generated/site',dst='$site',m=JSON.parse(fs.readFileSync(src+'/data/manifest.json'));for(const f of ['index.html','data/manifest.json',m.zonePrices.path.slice(1)]){fs.mkdirSync(path.dirname(path.join(dst,f)),{recursive:true});fs.copyFileSync(path.join(src,f),path.join(dst,f));}"
  node Tools/dukascopy-zone-snapshot.cjs $site artifacts/dukascopy-sql/source.json
  tool PaperTradeStore $MARKET --ensure-schema --load --output artifacts/dukascopy-paper-previous.json
  node Tools/h4-paper-update.cjs $site artifacts/dukascopy-paper-previous.json artifacts/dukascopy-paper-next.json
  tool PaperTradeStore $MARKET --save artifacts/dukascopy-paper-next.json --output artifacts/dukascopy-sql/ledger.json
  published || return 0
  node Tools/databases.cjs --save market
  keep dukascopy-sql artifacts/dukascopy-sql
}
daily() {
  node Tools/generated-site.cjs --restore
  node Tools/dukascopy-daily-checks.cjs
  node Tools/morning-health-checks.cjs
  node Tools/databases-checks.cjs
  build SeasonalityApp.slnx Tools/DukascopyImport/DukascopyImport.csproj
  node Tools/databases.cjs --restore prices market
  tool DukascopyImport $MARKET --export --output artifacts/dukascopy-sql/source.json
  mkdir -p artifacts/v3-live-ledger
  if [ -s "$KEPT/v3-live-ledger/ledger.json" ]; then cp "$KEPT/v3-live-ledger/ledger.json" artifacts/v3-live-ledger/
  elif [ -s data/generated/site/data/screener/v3-live-ledger.json ]; then cp data/generated/site/data/screener/v3-live-ledger.json artifacts/v3-live-ledger/ledger.json; fi
  ConnectionStrings__DefaultConnection="Data Source=$DB/prices.sqlite" node Tools/dukascopy-daily-run.cjs --build
  published || return 0
  node Tools/databases.cjs --save prices
  node Tools/dukascopy-daily-run.cjs --publish
  keep v3-live-ledger artifacts/v3-live-ledger
}
cot() {
  node Tools/generated-site.cjs --restore
  node Tools/cot-refresh-checks.cjs
  FORCE_COT=${FORCE:-false} node Tools/cot-refresh.cjs --gate
  grep -q '^run=true' "$GITHUB_OUTPUT" || { echo 'COT is current, nothing to do'; SKIP_HOST=1; return 0; }
  build SeasonalityApp.slnx
  dotnet run --project Tools/CotChecks/CotChecks.csproj -c Release
  node Tools/databases.cjs --restore cot
  ConnectionStrings__DefaultConnection="Data Source=$DB/cot.sqlite" dotnet bin/Release/net10.0/SeasonalityApp.dll --refresh-cot-export --output artifacts/cot-refresh | grep -vE 'SELECT|FROM|WHERE|ORDER|Executed' || test "${PIPESTATUS[0]}" = 0
  node Tools/cot-refresh.cjs --stage
  node Tools/build-screener.cjs artifacts/cot-site
  node Tools/build-opportunities.cjs artifacts/cot-site
  ConnectionStrings__DefaultConnection="Data Source=$DB/cot.sqlite" dotnet bin/Release/net10.0/SeasonalityApp.dll --render-static-shell --output artifacts/cot-site
  node Tools/prune-static-output.cjs artifacts/cot-site artifacts/cot-unpublished
  node Tools/static-site-checks.cjs artifacts/cot-site
  published || return 0
  node Tools/databases.cjs --save cot
  node Tools/cot-refresh.cjs --publish
}
stocks() {
  export STOCK_DATA=artifacts/stock-daily
  node Tools/stocks/checks.cjs
  # Company reports change slowly, download them once a week.
  local week; week=$(date -u +%G-%V); mkdir -p $STOCK_DATA/facts
  if [ -d "$KEPT/stock-facts/$week" ]; then cp -R "$KEPT/stock-facts/$week/." $STOCK_DATA/facts/; fi
  node Tools/stock-strategy/fetch.cjs --current
  node Tools/stock-strategy/fundamentals.cjs
  node Tools/stocks/daily.cjs --build
  rm -rf "$KEPT/stock-facts"; keep "stock-facts/$week" $STOCK_DATA/facts
  published || return 0
  node Tools/stocks/daily.cjs --publish
}
host() {
  local site=artifacts/public-site t
  node Tools/generated-site.cjs --restore
  mkdir -p $site/artifacts/daily-health
  cp -R data/generated/site/. $site/
  # Current code wins over the assets saved with the last calculation.
  cp -R wwwroot/. $site/
  node Tools/retire-htf-snapshot.cjs $site
  cp artifacts/daily-health/*.json $site/artifacts/daily-health/
  for t in generated-site-checks data-runs-checks trade-zones-checks trade-zone-view-state-checks trade-zone-table-checks fm-trade-zones-checks h4-paper-checks h4-paper-table-checks h4-backtest-checks h4-backtest-format-checks cot-refresh-checks h4-paper-research-checks chart-time-checks market-date-checks htf-retirement-checks; do node Tools/$t.cjs; done
  node Tools/strategy-lab-checks.cjs wwwroot/research/strategy-lab-pilot.json
  node Tools/fm-order-blocks-checks.cjs wwwroot/research/fm-outlook-pilot.json
  [ -f bin/Release/net10.0/SeasonalityApp.dll ] || build SeasonalityApp.slnx
  ConnectionStrings__DefaultConnection="Data Source=$DB/unused.sqlite" dotnet bin/Release/net10.0/SeasonalityApp.dll --render-static-shell --output $site
  node Tools/zone-prices-checks.cjs $site
  node Tools/preserve-published-h4.cjs $site false
  node Tools/dukascopy-zone-snapshot.cjs $site "$KEPT/dukascopy-sql/source.json"
  node Tools/dukascopy-backtest-history.cjs $site "$KEPT/dukascopy-sql/source.json"
  if [ -s "$KEPT/dukascopy-sql/ledger.json" ]; then cp "$KEPT/dukascopy-sql/ledger.json" $site/data/h4-paper/ledger.json; fi
  node Tools/dukascopy-publication-checks.cjs $site
  node Tools/fm-outlook-live-checks.cjs $site
  node Tools/stocks/host.cjs $site
  node Tools/prune-static-output.cjs $site artifacts/unpublished-json
  node Tools/static-site-checks.cjs $site
  # A failed calculation is shown in the Data view while the last good numbers stay.
  if [ -s "$KEPT/failed-health/latest.json" ]; then cp "$KEPT"/failed-health/*.json $site/artifacts/daily-health/; fi
  published || return 0
  node Tools/hosted-site.cjs $site
  python3 -I /usr/local/bin/update.py /www "file://$SEASONALITY_STORE/hosted-site/"
  echo "$CODE" > "$STATE/hosted-code"
}

started=$(date +%s)
# A subshell keeps "set -e" working inside the job.
set +e; ( set -e; "$JOB"; [ -z "${SKIP_HOST:-}" ] || touch "$WORK/skip" ); status=$?; set -e
if [ "$JOB" = daily ] && published; then
  rm -rf "$KEPT/failed-health"
  if [ $status -ne 0 ]; then
    JOB_STATUS=failure PUBLISH_OUTCOME=failure FAILURE_STAGE='Dukascopy daily analytics' node Tools/finalize-morning-health.cjs || true
    keep failed-health artifacts/daily-health; git checkout -q -- artifacts/daily-health || true
  fi
fi
if [ "$JOB" != host ] && [ ! -e "$WORK/skip" ] && { [ $status -eq 0 ] || [ "$JOB" = daily ]; }; then
  # Host from a clean tree so leftovers of the calculation cannot leak into the website.
  git clean -qfdx -e bin -e obj -e data/generated/site; git checkout -q -- .
  set +e; ( set -e; host ); hosted=$?; set -e
  [ $hosted -eq 0 ] || status=$hosted
fi
echo "$JOB finished with status $status after $(( $(date +%s) - started )) s"
exit $status
