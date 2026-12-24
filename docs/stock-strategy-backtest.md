# Zpětný test: dlouhodobá strategie a swing na weekly demand zónách

Stav k 24. 12. 2026. Výzkum pravidel, ne investiční doporučení.

## Závěr

- **Dlouhodobá strategie:** 17,0 % ročně proti 14,2 % u S&P 500 (SPY s dividendami), 2013–2026. Výhoda není prokázaná: všechny testované akcie se stejnou vahou daly 15,2 % a pravidla porazila jen 89 % z 300 náhodných portfolií o 20 akciích. Nejvyšší pokles byl horší (−28 % proti −24 %, měřeno po čtvrtletích).
- **Swing:** vstup v zóně byl v průměru lepší než náhodný vstup do stejné akcie, v obou obdobích. Výhoda je malá a jako celý účet strategie od roku 2016 index neporazila.
- **Kvalita, růst, sleva a trend:** žádný z faktorů samostatně neměl statisticky průkaznou výhodu v obou obdobích.

## Dlouhodobá strategie

Čtvrtletně, 20 míst po 5 %, volná místa drží SPY. Nákup z horních 20 % podle kvality a růstu, při ocenění pod vlastním mediánem a s trendem ne horším než trh. Prodej po vypadnutí z horních 40 %. Náklady 0,1 % na každou stranu (v modelu započteny dvojnásobně). Postupný nákup po částech se netestoval.

| Ročně | 2013–19 | 2020–26 | Celkem | Největší pokles |
|---|---|---|---|---|
| S&P 500 | 14,3 % | 14,0 % | 14,2 % | −24 % |
| Stejné akcie, stejná váha | 16,7 % | 13,7 % | 15,2 % | −28 % |
| Navržená pravidla | 16,7 % | 17,4 % | 17,0 % | −28 % |
| Bez podmínky slevy | 16,3 % | 16,1 % | 16,2 % | −28 % |
| Bez podmínky trendu | 16,7 % | 16,4 % | 16,5 % | −29 % |

Náhodná portfolia: medián 15,1 %, 5.–95. percentil 12,5–17,7 %.

## Swing

První návrat do zóny do 252 obchodních dnů, S&P 500 nad 200denním průměrem, stop 0,1 ATR pod zónou, cíl 2–3násobek rizika, limit 60 nebo 120 dnů. Když den zasáhne stop i cíl, počítá se stop. Kontrola: až 10 náhodných vstupů do stejné akcie do 126 dnů od obchodu, se stejně vzdáleným stopem.

| Varianta (cíl 3R, 120 dnů, akcie nad SMA200) | Obchodů | Úspěšnost | Průměr na obchod | Náhodný vstup |
|---|---|---|---|---|
| 2001–2015 | 1 706 | 34 % | 1,71 % | 1,07 % |
| 2016–2026 | 2 469 | 32 % | 1,22 % | 0,78 % |
| 2016–2026, jen kvalitní firmy | 903 | 34 % | 1,67 % | 0,99 % |

Účet s nejvýše 10 pozicemi, 1 % rizika a 10 % kapitálu na obchod; volná hotovost bez úroku:

| Od roku 2016 | Ročně | Největší pokles | Průměrně investováno |
|---|---|---|---|
| S&P 500 | 14,4 % | −34 % | 100 % |
| 3R, 60 dnů | 8,8 % | −21 % | 69 % |
| 3R, 120 dnů, SMA200 | 5,6 % | −23 % | 61 % |
| 3R, 120 dnů, SMA200, kvalita | 7,2 % | −17 % | 44 % |

Zhruba dva ze tří obchodů končí ztrátou a výsledek táhne menšina velkých zisků. V jednotlivých letech zóny náhodný vstup často neporazily (např. 2018, 2020, 2022, 2025).

## Omezení

- **Chybějící zaniklé firmy:** Yahoo nemá ceny většiny vyřazených titulů. Pokrytí členů indexu je 43 % v roce 2001, 67 % v roce 2013, 87 % v roce 2020 a 98 % v roce 2026. Účetní data mají jen dnešní členové indexu. Absolutní výnosy jsou proto nejspíš nadhodnocené; férovější je srovnání se stejnými akciemi.
- U 18 titulů Yahoo ceny ani zánik nepotvrdilo; některé staré tickery může dnes používat jiná firma.
- Swing má 16 variant; vybrat zpětně tu nejlepší by výsledek přikrášlilo.
- Daně, měna CZK/USD a poplatky konkrétního brokera nejsou započtené.
- Dukascopy má denní akciové CFD zhruba od roku 2017, bez úprav o splity a dividendy, proto test používá Yahoo.

## Ověření

Zóny přepočtené jen z dat známých k danému dni se u 6 akcií a 2 dat shodují s uloženými (50 z 50). Každý obchod ve vzorovém souboru použil dříve potvrzenou zónu. Účetní údaj vstupuje do výpočtu až po datu podání u SEC.

## Spuštění

```
node Tools/stock-strategy/fetch.cjs
node Tools/stock-strategy/coverage.cjs
node Tools/stock-strategy/zones.cjs
node Tools/stock-strategy/fundamentals.cjs
node Tools/stock-strategy/long-term.cjs
node Tools/stock-strategy/swing.cjs
node Tools/stock-strategy/checks.cjs
```

Data se ukládají do `artifacts/stock-strategy/` mimo git.

## Sledování nanečisto v aplikaci

Sekce „Akcie“ (`/stocks/`) má vlastní běh „Stock strategies“ v pondělí až sobotu před otevřením USA. Nepoužívá SQL a jeho chyba nezastaví zbytek webu.

- `data/stocks/ledger.json` v gitu je jediný trvalý deník. Čekající příkazy se ukládají předem, uzavřené obchody se už nemění a publikace to kontroluje.
- Výsledek pro web je ve vydání `stocks-data` na GitHubu a každý běh ho nahradí.
- Pravidla `stock-swing-v1` a `stock-long-v1` jsou v `Tools/stocks/ledger.cjs`. Změna pravidel znamená novou verzi a nový oddíl deníku.
- Odchylky od zpětného testu: jedna firma má nejvýš jednu otevřenou pozici a z překrývajících se zón platí jen nejvyšší.
- Vyhodnocení po 12 měsících a aspoň 100 uzavřených swingových obchodech; když swing nepřekoná kontrolní firmy, končí.
