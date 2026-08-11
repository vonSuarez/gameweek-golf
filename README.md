# Gameweek Golf *(working title — name and domain undecided)*

Fantasy football for the Premier League where **every gameweek is its own tournament**.

Same player pool, same prices, same scoring you already know from FPL. The
difference is what carries forward. You might score 74 and win the week, but
the 74 goes nowhere. The only thing that reaches the table is a placement
point — in a ten-manager league the winner takes 10 and last place takes 1.
Transfers are free and unlimited between rounds.

A disaster week costs you nine points instead of sixty, and the thing worth
chasing is winning this Saturday rather than surviving a nine-month grind.

**From the simulation** (`node test/simulate.js`): over 38 rounds in a
ten-manager league, **8 of 10 managers win at least one week**, and the gap
from first to last is 83 points instead of the 438 you get from raw FPL totals.

---

## Setup

```bash
npm install
psql "$DATABASE_URL" -f schema.sql
```

Environment variables (Vercel → Settings → Environment Variables):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string |
| `SYNC_SECRET`  | Guards `/api/sync` and `/api/settle` |

First sync:

```bash
curl "https://<domain>/api/sync?secret=$SYNC_SECRET"
```

## Endpoints

| Route | Does |
|---|---|
| `GET /api/sync?secret=` | Mirrors clubs, players, prices and gameweeks from FPL |
| `GET /api/sync?secret=&live=1` | Pulls live points for the current gameweek |
| `GET /api/settle?secret=` | Settles every finished round |
| `GET /api/settle?secret=&gw=3&provisional=1` | Provisional table mid-round |
| `POST /api/session` | `register` / `create` / `join` / `settings` / `me` |
| `GET /api/players` | The player pool with prices |
| `GET/POST /api/team` | Load and save the squad for a round |
| `GET /api/league?id=` | Season table, scorecard and weekly winners |
| `GET/POST /api/ledger?id=` | The pot; POST is admin-only settlement |

Cron lives in `vercel.json`: sync at 04:00, settle at 06:00. On matchdays it is
worth hitting `?live=1` every five minutes, either with extra cron entries or an
external pinger.

## Rules as implemented

- 15-player squad: 2 GK, 5 DEF, 5 MID, 3 FWD
- 100.0m budget, maximum 3 players from one club
- 11 starters, captain doubles, vice takes over if the captain doesn't play
- Auto-subs off the bench in order, never breaking the formation
- Free transfers between rounds, no point deductions
- **If someone forgets to set a team, last week's team carries over.** Nobody
  gets a zero for forgetting — a manager who gets a zero for forgetting does
  not come back
- Round ties break on captain points, then bench points, then who saved first.
  There is always exactly one winner of the week
- Optional: `leagues.drop_worst` ignores the worst N rounds (12 = best 26 of 38)

## League settings (admin picks at creation)

| Setting | Options |
|---|---|
| `scoring` | **`flat`** (10…1, everyone scores — the default and the recommended setting), `top5` (5-4-3-2-1), `f1` (25-18-15…) |
| `drop_worst` | 0, 6 or 12 worst rounds dropped |
| `currency` | GBP, USD, EUR, ISK |
| `stake_unit` | A free-text unit instead of currency — "pint", "coffee", "honour point" |
| `buy_in` | Season buy-in per manager — **0 by default** |
| `penalty` | Charged to whoever finishes last in a round — **0 by default** |
| `season_penalty` | Charged to whoever finishes bottom of the season table — **0 by default** |

### The pot is optional

Stakes are something a league opts into, not part of the game. All three money
settings default to zero, the stakes section is collapsed when you create a
league, and a league that leaves them alone never sees a pot tab at all.

Two penalties are available and they are independent — a league can run one,
both, or neither:

- **Weekly**: whoever posts the lowest score in a round. Written during
  settlement, never on a provisional table, since last place moves all weekend.
- **Season**: whoever finishes bottom of the final table. Charged once every
  gameweek is played and settled. A tie for the wooden spoon means nobody pays —
  better to let it go than to charge someone on a coin flip.

The `ledger` table holds one row per movement: buy-ins, penalties, payments and
adjustments. The penalty is written during settlement (`settle.js`) and never on
a provisional table — last place changes all weekend. A unique index guarantees
one penalty per manager per round however many times settlement runs.

**Nothing here moves money.** It is a shared tab that the admin marks off by
hand. That is a deliberate decision, not an unfinished feature — see the legal
section.

### How the scoring presets behave

`node test/compare-scoring.js` runs 200 seasons under each:

```
preset  blank weeks   seasons with     leader-to-last   4th can still
        per bottom-   almost nothing   spread           catch 1st with
        half manager  scored                            8 rounds left
--------------------------------------------------------------------------
flat           0.0               0              139              97%
top5          24.4               4               81              70%
f1             0.0               0              334              14%
```

`flat` is the one the game was designed around: with ten managers, winning a
week is worth 10, last place still banks 1, and **nobody ever scores zero**.
A test asserts this holds for every league size from 2 to 20.

Under `top5`, a bottom-half manager opens the app and sees a zero next to their
name in 24 of 38 weeks. That is exactly the group the game exists to keep. The
setting is still offered — it is a league's call, not ours.

## How to test it

### 1. Locally, before touching any infrastructure

```bash
npm install
npm test
```

`npm test` runs the unit tests and then a full end-to-end test that boots a
real Postgres in-process (PGlite), applies `schema.sql`, and drives the actual
API handlers. It registers ten managers, creates a league, saves squads,
rejects an illegal one, plays two gameweeks, settles them, checks the placement
points, re-settles to prove idempotency, charges and clears a debt, and
verifies that a manager who forgets gets last week's team carried over.

Nothing is mocked except the FPL feed. If this passes, the SQL is valid and the
handlers work together.

```bash
npm run simulate   # what a whole season looks like
npm run compare    # the three scoring presets side by side
```

### 2. Against real infrastructure

```bash
# Neon: create a project, copy the connection string
psql "$DATABASE_URL" -f schema.sql

# Vercel: link the repo, set DATABASE_URL and SYNC_SECRET, deploy
curl "https://<domain>/api/sync?secret=$SYNC_SECRET"
```

That last call is the one thing the local tests cannot cover — it is the only
place the code talks to FPL. A healthy response looks like:

```json
{ "synced": true, "clubs": 20, "gameweeks": 38, "players": 700-ish }
```

If it fails, the likely causes are a missing user-agent header (already set),
FPL being down, or `DATABASE_URL` not reaching Neon.

### 3. Click through the app without waiting for a real gameweek

```bash
DATABASE_URL=... DEMO_BASE_URL=https://<domain> npm run demo
```

This creates a ten-manager Demo League with squads, settled results and a
populated pot, then prints a sign-in link per manager. Open one and you are
that manager; the first link is the admin, so that is where the pot is
editable. Re-run with `--wipe` to clear it.

Worth checking by hand once it is up:

- The pot tab is **absent** in a league created without stakes
- Saving a squad over budget shows a specific error, not a generic one
- "Copy last week" warns when price rises have pushed you over
- The deadline countdown turns red inside six hours
- It all works on a phone — that is where people will actually pick teams

## Legal

- Game rules and scoring systems are not protected by copyright — mirroring
  FPL's scoring is fine
- **Money**: the app takes no payments and holds no funds. The moment a platform
  holds the pot itself, it is in licensed territory in a long list of countries,
  and that applies wherever the user is. A tab that players settle between
  themselves is a different thing entirely
- Player data comes from FPL's undocumented API. That is tolerated in practice
  for free companion sites, but if this starts earning revenue, either set our
  own player prices or license data from Opta/Sportradar
- **No "Premier League" or "FPL" in the domain, title or marketing**, and no
  club badges. Use club abbreviations and colours

## Not verified yet

- **The FPL sync has never run against the live API.** Everything else is
  covered by the end-to-end test, but `/api/sync` needs one real call. Do that
  first.
- No load testing. Fine for mates' leagues; unknown above a few thousand.

## To do

- Name and domain
- Shareable weekly result card (Panini-style)
- Deadline notifications (push or email)
- League settings UI for admins after creation (the API already accepts
  `action: 'settings'`; nothing calls it yet)
