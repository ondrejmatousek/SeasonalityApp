# Seasonality App na Oracle Cloud

Adresa: https://seasonality.138-2-189-34.sslip.io (server sdílený s TradeReplay, WildSpirit a DDFactory).

Běží tu hotový statický web i se všemi daty. Výpočty dál dělá GitHub Actions a databáze zůstávají v Azure SQL. Web na Azure běží souběžně jako záloha.

| Část | Kde |
|---|---|
| Web a data | `/srv/seasonality/www/current` (odkaz na jednu ze 3 posledních verzí v `releases`) |
| Aktualizace | `/srv/seasonality/app/update.py`, `seasonality-update.timer` každých 5 minut |
| Kontejner | Compose projekt `seasonality` v `/srv/seasonality/app`, `127.0.0.1:4178` |
| HTTPS | sdílené Caddy, blok `Caddyfile.shared` přidaný do `/srv/tradereplay/deploy/Caddyfile` |

GitHub po všech kontrolách nahraje web do vydání `hosted-site`. Server si ho sám stáhne, ověří kontrolní součet a přepne na něj najednou. GitHub nemá k serveru žádný přístup. Když se stažení nepovede, běží dál předchozí verze.

```sh
systemctl list-timers seasonality-update.timer
sudo journalctl -u seasonality-update -n 20 --no-pager
sudo systemctl start seasonality-update.service      # aktualizovat hned
cd /srv/seasonality/app && sudo docker compose ps
```

Návrat k předchozí verzi: zastavit časovač a přepnout odkaz, jinak se nová verze znovu stáhne.

```sh
sudo systemctl stop seasonality-update.timer
ls /srv/seasonality/www/releases
sudo -u seasonality ln -sfn releases/<verze> /srv/seasonality/www/current
```

Změna `/srv/tradereplay/deploy/Caddyfile` se bez výpadku načte takto (běžící kontejner nemusí vidět změnu připojeného souboru, proto se posílá dovnitř):

```sh
sudo docker exec -i tradereplay-caddy-1 sh -c 'cat > /tmp/Caddyfile && caddy validate --adapter caddyfile --config /tmp/Caddyfile && caddy reload --adapter caddyfile --config /tmp/Caddyfile' < /srv/tradereplay/deploy/Caddyfile
```
