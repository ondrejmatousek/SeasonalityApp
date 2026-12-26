# Seasonality App na Oracle Cloud

Web: https://seasonalityapp.8a02bd22.nip.io, funguje i starší https://seasonality.138-2-189-34.sslip.io (server sdílený s TradeReplay, WildSpirit a DDFactory).

Na serveru běží web, databáze i všechny výpočty. GitHub drží jen kód, kontroly kódu a hlídání webu. Azure se nepoužívá.

| Část | Kde na serveru |
|---|---|
| Nasazené soubory | `/srv/seasonality/app` (obsah této složky a `.env` s číslem uživatele) |
| Web | kontejner `seasonality-web-1`, `127.0.0.1:4178`, složka `/srv/seasonality/www/current` |
| Databáze | `/srv/seasonality/state/releases/databases`, soubory SQLite, posledních 14 verzí od každé |
| Zveřejněná data a historie | `/srv/seasonality/state/repository.git` a `state/releases` |
| Úlohy | `seasonality-job@<úloha>.timer`, jednorázový kontejner `seasonality-jobs` |
| Archiv z Azure SQL | `/srv/seasonality/archive/azure-sql-2026-12-26`, úplná kopie všech pěti databází |

## Úlohy (časy UTC)

| Úloha | Kdy | Co dělá |
|---|---|---|
| `collect` | po–pá 02:23 a pak po čtyřech hodinách | svíčky Dukascopy a H4 papertrading |
| `daily` | denně 03:41 | ceny akcií, sezónnost, screener |
| `stocks` | po–so 05:11 | sekce Akcie |
| `cot` | pá 20–22, so 01:15 a 04:15, ne a po 21:45 | COT reporty, jen když vyšly nové |
| `host` | každých 15 minut | přestaví web, jen když se na GitHubu změnil kód |

Úlohy běží vždy po jedné. Každá začíná z čisté kopie, a když selže, databáze i web zůstanou v posledním dobrém stavu. Změna kódu v `master` se na webu objeví sama do 15 minut.

```sh
systemctl list-timers 'seasonality-*'
sudo journalctl -u seasonality-job@daily -n 50 --no-pager
sudo systemctl start seasonality-job@daily         # spustit hned
```

Když web přestane odpovídat nebo data zestárnou, spadne na GitHubu běh „Website watch“ a přijde e-mail.

## Návrat k dřívější verzi

Web: `ls /srv/seasonality/www/releases` a potom `sudo -u seasonality ln -sfn releases/<verze> /srv/seasonality/www/current`. Další úspěšná úloha zveřejní novou verzi.

Databáze: vadnou nejnovější verzi v `state/releases/databases` přesunout jinam. Úlohy si vždy berou nejnovější soubor podle názvu.

## Změna souborů v této složce

```sh
git -c core.autocrlf=false archive --format=tar HEAD:deploy/oracle | ssh ubuntu@138.2.189.34 'sudo tar -xf - --no-same-owner -C /srv/seasonality/app'
```

Na serveru pak podle toho, co se změnilo: `sudo docker build -t seasonality-jobs jobs`, `sudo docker compose up -d web`, nebo zkopírovat `seasonality-job@*` do `/etc/systemd/system` a spustit `sudo systemctl daemon-reload`.

## Vlastní doména

1. U registrátora nastavit záznam `A` na `138.2.189.34`.
2. V bloku Seasonality v `/srv/tradereplay/deploy/Caddyfile` přidat doménu před stávající adresu, oddělenou čárkou. Certifikát si Caddy vyřídí samo.
3. Načíst nastavení bez výpadku:

```sh
sudo docker exec -i tradereplay-caddy-1 sh -c 'cat > /tmp/Caddyfile && caddy validate --adapter caddyfile --config /tmp/Caddyfile && caddy reload --adapter caddyfile --config /tmp/Caddyfile' < /srv/tradereplay/deploy/Caddyfile
```

4. Adresu změnit v `Tools/site-origin.cjs`.
