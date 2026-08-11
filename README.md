# Umferðaleikurinn *(vinnuheiti — nafn og lén óákveðið)*

Fantasy fyrir ensku úrvalsdeildina þar sem **hver umferð er sitt eigið mót**.

Sama leikmannaval, sömu verð og sama stigakerfi og í FPL. Munurinn er hvað
flyst áfram: þú skorar kannski 74 stig og vinnur vikuna, en 74 fylgja þér ekki.
Það eina sem fer í töfluna er sætisstigið — í 10 manna deild fær sigurvegarinn
10 stig og síðasta sætið 1. Frjáls skipti fyrir hverja umferð, engin refsing.

Þannig kostar hræðileg vika þig 9 stig í stað 60, og fókusinn er á að vinna
vikuna frekar en að klára níu mánaða langhlaup.

**Úr hermuninni** (`node test/simulate.js`): í 10 manna deild yfir 38 umferðir
vinnur **8 af 10 stjórum að minnsta kosti eina viku**, og bilið frá efsta til
neðsta sætis er 83 stig í stað 438 í venjulegu FPL-stigasafni.

---

## Uppsetning

```bash
npm install
psql "$DATABASE_URL" -f schema.sql
```

Umhverfisbreytur (Vercel → Settings → Environment Variables):

| Breyta | Til hvers |
|---|---|
| `DATABASE_URL` | Neon Postgres tengistrengur |
| `SYNC_SECRET`  | Verndar `/api/sync` og `/api/settle` |

Fyrsta samstilling:

```bash
curl "https://<lén>/api/sync?secret=$SYNC_SECRET"
```

## Endapunktar

| Slóð | Hlutverk |
|---|---|
| `GET /api/sync?secret=` | Sækir félög, leikmenn, verð og umferðir úr FPL |
| `GET /api/sync?secret=&live=1` | Sækir lifandi stig yfirstandandi umferðar |
| `GET /api/settle?secret=` | Gerir upp allar kláraðar umferðir |
| `GET /api/settle?secret=&gw=3&provisional=1` | Bráðabirgðastaða í miðri umferð |
| `POST /api/session` | `register` / `create` / `join` / `me` |
| `GET /api/players` | Leikmannapotturinn með verðum |
| `GET/POST /api/team` | Sækja og vista lið umferðarinnar |
| `GET /api/league?id=` | Stigatafla, skorkort og sigurvegarar vikunnar |

Cron er stillt í `vercel.json`: samstilling kl. 04 og uppgjör kl. 06 daglega.
Á leikdögum er gott að keyra `?live=1` á 5 mínútna fresti — annaðhvort með
fleiri cron-færslum eða utanaðkomandi ping.

## Reglurnar eins og þær eru útfærðar

- 15 manna hópur: 2 markverðir, 5 varnarmenn, 5 miðjumenn, 3 sóknarmenn
- 100.0m budget, hámark 3 leikmenn frá sama félagi
- 11 í byrjunarliði, fyrirliði tvöfaldar, varafyrirliði tekur við ef fyrirliði spilar ekki
- Sjálfvirkar skiptingar af bekknum, í röð, án þess að brjóta leikkerfið
- Frjáls skipti milli umferða, engin refsistig
- **Gleymi einhver að stilla lið færist síðasta lið sjálfkrafa yfir.** Enginn fær núll
  fyrir að gleyma — sá sem fær núll kemur ekki aftur
- Jafntefli í umferð leysast á fyrirliðastigum, síðan bekkjarstigum, síðan
  hver vistaði á undan. Það er alltaf einn sigurvegari vikunnar
- Valfrjálst: `leagues.drop_worst` lætur verstu N umferðirnar falla út
  (12 = bestu 26 af 38)

## Deildarstillingar (stjórnandi velur við stofnun)

| Stilling | Valkostir |
|---|---|
| `scoring` | `flat` (10…1, allir skora — sjálfgefið), `top5` (5-4-3-2-1), `f1` (25-18-15…) |
| `drop_worst` | 0, 6 eða 12 verstu umferðir falla út |
| `currency` | GBP, USD, EUR, ISK |
| `stake_unit` | Frjáls eining í stað gjaldmiðils — „bjór", „kaffi", „heiðursstig" |
| `buy_in` | Þátttökugjald á stjóra |
| `penalty` | Sekt á þann sem verður síðastur í umferð |

### Potturinn

`ledger`-taflan geymir hverja hreyfingu: þátttökugjöld, sektir, greiðslur og
leiðréttingar. Sektin er skrifuð sjálfkrafa í uppgjöri (`settle.js`) og aldrei
í bráðabirgðastöðu — síðasta sætið breytist alla helgina. Einstakt index tryggir
eina sekt á stjóra á umferð, sama hversu oft uppgjörið er endurkeyrt.

**Appið hreyfir enga peninga.** Þetta er skuldabók sem stjórnandi merkir við
handvirkt. Það er meðvituð ákvörðun, ekki ókláraður eiginleiki — sjá lagalega
kaflann.

### Hvernig stigakerfin haga sér

`node test/compare-scoring.js` keyrir 200 tímabil á hverju kerfi:

```
preset  blankar vikur   tímabil með      bil efsta        4. sæti nær enn
        á stjóra í      nánast engu      að neðsta        1. sæti með 8
        neðri helmingi  skoruðu                           umferðir eftir
--------------------------------------------------------------------------
flat            0.0             0              139              97%
top5           24.4             4               81              70%
f1              0.0             0              334              14%
```

Með `top5` sér stjóri í neðri helmingi núll við nafnið sitt í 24 af 38 vikum.
Það er nákvæmlega hópurinn sem leikurinn er hannaður til að halda inni.
Stillingin er samt í boði — þetta er deildarval, ekki okkar.

## Prófanir

```bash
npm test                     # stigareglur, skiptingar, fyrirliði, sætisstig, sektir
node test/simulate.js        # hvernig heilt tímabil lítur út
node test/compare-scoring.js # stigakerfin þrjú borin saman
```

## Lagalegt

- Leikreglur og stigakerfi njóta ekki höfundaréttarverndar — óhætt að spegla FPL
- **Peningar**: appið tekur ekki við greiðslum og heldur ekki á fé. Um leið og
  vettvangur tekur við pottinum sjálfur er komið á svæði sem er leyfisskylt í
  fjölda landa. Skuldabók sem notendur gera upp sín á milli er allt annar hlutur
- Leikmannagögn eru sótt úr óskjalfestu FPL-API. Það er þolað í reynd fyrir
  ókeypis hliðarsíður, en ef leikurinn fer að skila tekjum ætti annaðhvort að
  setja eigin verð á leikmenn eða kaupa gögn frá Opta/Sportradar
- **Ekkert „Premier League" eða „FPL" í léni, titli eða markaðsefni**, og engin
  félagsmerki. Notaðu skammstafanir félaga og liti

## Eftir er

- Nafn og lén
- Vikulegt uppgjörskort til að deila (Panini-stíll, eins og wintheworldcup)
- Tilkynningar fyrir frest (push eða tölvupóstur)
- Enskur texti — allur sýnilegur texti er í `index.html`, engin þýðingarvél enn
