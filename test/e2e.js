// End-to-end test. Boots a real Postgres in-process, runs schema.sql against
// it, and drives the actual API handlers — no mocked database, no mocked
// scoring. The only thing faked is the FPL feed itself.
//
//   node test/e2e.js
//
// If this passes, the SQL is valid, the handlers work together, and a full
// gameweek settles correctly including the ledger.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const lib = require('../api/_lib');

const ROOT = path.join(__dirname, '..');
let db;

// ---------- test harness ----------

function request({ method = 'GET', query = {}, body = null, token = null }) {
  const headers = {};
  if (token) headers['x-manager-token'] = token;
  return {
    method, query, headers,
    body: body || undefined,
    [Symbol.asyncIterator]: async function* () { if (body) yield Buffer.from(JSON.stringify(body)); },
  };
}

function response() {
  const res = {
    statusCode: 200, payload: null,
    setHeader() {},
    status(c) { res.statusCode = c; return res; },
    send(s) { res.payload = JSON.parse(s); return res; },
  };
  return res;
}

async function call(handler, opts) {
  const res = response();
  await handler(request(opts), res);
  return res;
}

function expectOk(res, label) {
  assert.strictEqual(res.statusCode, 200,
    `${label} failed with ${res.statusCode}: ${JSON.stringify(res.payload)}`);
  return res.payload;
}

// ---------- fake league data ----------

const CLUBS = [
  [1, 'Arsenal', 'ARS'], [2, 'Chelsea', 'CHE'], [3, 'Liverpool', 'LIV'],
  [4, 'Man City', 'MCI'], [5, 'Newcastle', 'NEW'], [6, 'Spurs', 'TOT'],
];

// 6 clubs x (2 GK, 5 DEF, 5 MID, 3 FWD) = 90 players, enough to build squads
// that respect the three-per-club cap.
function fakePlayers() {
  const out = [];
  let id = 1;
  for (const [clubId, , short] of CLUBS) {
    const shape = [[1, 2], [2, 5], [3, 5], [4, 3]];
    for (const [position, count] of shape) {
      for (let i = 0; i < count; i++) {
        out.push({
          id: id++, web_name: `${short}${position}${i}`, club_id: clubId,
          position, now_cost: 40 + position * 5 + i * 3,
          status: 'a', total_points: 20 + ((id * 7) % 60),
        });
      }
    }
  }
  return out;
}

async function seedReferenceData(players) {
  for (const [id, name, short] of CLUBS) {
    await lib.sql`insert into clubs (id, name, short_name) values (${id}, ${name}, ${short})`;
  }
  for (const p of players) {
    await lib.sql`
      insert into players (id, web_name, first_name, second_name, club_id, position,
                           now_cost, status, news, chance, total_points, form)
      values (${p.id}, ${p.web_name}, 'A', 'B', ${p.club_id}, ${p.position},
              ${p.now_cost}, 'a', '', 100, ${p.total_points}, 3.0)`;
  }
  // Gameweek 1 is open (deadline in the future), gameweek 2 is later.
  await lib.sql`
    insert into gameweeks (id, name, deadline, is_current, is_next, finished, data_checked)
    values (1, 'Gameweek 1', ${new Date(Date.now() + 864e5).toISOString()}, true, false, false, false),
           (2, 'Gameweek 2', ${new Date(Date.now() + 7 * 864e5).toISOString()}, false, true, false, false)`;
}

// Build a legal 15-player squad within budget, offset so different managers
// end up with different teams.
function buildSquad(players, offset) {
  const need = { 1: 2, 2: 5, 3: 5, 4: 3 };
  const picks = [];
  const clubUse = {};
  const order = [1, 2, 3, 4];

  for (const pos of order) {
    const pool = players
      .filter((p) => p.position === pos)
      .sort((a, b) => a.now_cost - b.now_cost);
    const rotated = pool.slice(offset % pool.length).concat(pool.slice(0, offset % pool.length));
    let taken = 0;
    for (const p of rotated) {
      if (taken >= need[pos]) break;
      if ((clubUse[p.club_id] || 0) >= 3) continue;
      clubUse[p.club_id] = (clubUse[p.club_id] || 0) + 1;
      picks.push(p);
      taken++;
    }
    assert.strictEqual(taken, need[pos], `could not fill position ${pos}`);
  }

  // Slots: 1 GK, 3 DEF, 4 MID, 3 FWD starting; bench keeper first.
  const gk = picks.filter((p) => p.position === 1);
  const def = picks.filter((p) => p.position === 2);
  const mid = picks.filter((p) => p.position === 3);
  const fwd = picks.filter((p) => p.position === 4);

  const xi = [gk[0], ...def.slice(0, 3), ...mid.slice(0, 4), ...fwd.slice(0, 3)];
  const bench = [gk[1], def[3], def[4], mid[4]];

  return [
    ...xi.map((p, i) => ({
      element: p.id, slot: i + 1,
      is_captain: i === 8, is_vice: i === 9,
    })),
    ...bench.map((p, i) => ({ element: p.id, slot: 12 + i })),
  ];
}

// ---------- the test ----------

(async () => {
  db = new PGlite();
  lib.setSql((strings, ...values) => db.sql(strings, ...values).then((r) => r.rows));

  process.env.SYNC_SECRET = 'test-secret';

  // ---- schema ----
  const schema = fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8');
  await db.exec(schema);
  console.log('  schema.sql applied cleanly');

  const players = fakePlayers();
  await seedReferenceData(players);
  console.log(`  seeded ${CLUBS.length} clubs, ${players.length} players, 2 gameweeks`);

  // Handlers are required after setSql so they share the injected client.
  const session = require('../api/session');
  const team = require('../api/team');
  const league = require('../api/league');
  const ledger = require('../api/ledger');
  const settle = require('../api/settle');

  // ---- register ten managers ----
  const managers = [];
  for (let i = 0; i < 10; i++) {
    const r = expectOk(await call(session, {
      method: 'POST', body: { action: 'register', name: `Manager ${i + 1}` },
    }), 'register');
    managers.push({ ...r.manager, token: r.token });
  }
  assert.strictEqual(managers.length, 10);
  console.log('  registered 10 managers');

  // ---- admin creates a league with stakes switched on ----
  const created = expectOk(await call(session, {
    method: 'POST', token: managers[0].token,
    body: {
      action: 'create', name: 'The Office League',
      scoring: 'flat', drop_worst: 0,
      currency: 'GBP', buy_in: 10, penalty: 2, season_penalty: 20,
    },
  }), 'create league');
  const leagueId = created.league.id;
  assert.match(created.league.code, /^[A-Z2-9]{6}$/, 'join code is readable');
  assert.strictEqual(Number(created.league.penalty), 2);
  assert.strictEqual(Number(created.league.season_penalty), 20);
  console.log(`  league created, join code ${created.league.code}`);

  // ---- a default league has no stakes at all ----
  const plain = expectOk(await call(session, {
    method: 'POST', token: managers[1].token, body: { action: 'create', name: 'Just Football' },
  }), 'create plain league');
  assert.strictEqual(Number(plain.league.buy_in), 0);
  assert.strictEqual(Number(plain.league.penalty), 0);
  assert.strictEqual(Number(plain.league.season_penalty), 0);
  assert.strictEqual(plain.league.scoring, 'flat', 'default is everyone-scores');
  console.log('  default league: no buy-in, no penalties, flat scoring');

  // ---- everyone joins ----
  for (const m of managers.slice(1)) {
    expectOk(await call(session, {
      method: 'POST', token: m.token,
      body: { action: 'join', code: created.league.code },
    }), 'join');
  }
  const meView = expectOk(await call(session, { token: managers[3].token, query: { action: 'me' } }), 'me');
  assert.strictEqual(meView.leagues[0].members, 10);
  assert.strictEqual(meView.leagues[0].is_admin, false, 'joiners are not admins');
  console.log('  all 10 joined; admin flag correct');

  // ---- nine submit teams, one forgets ----
  const squads = {};
  for (let i = 0; i < 9; i++) {
    squads[managers[i].id] = buildSquad(players, i * 2);
    const r = await call(team, {
      method: 'POST', token: managers[i].token,
      body: { league: leagueId, picks: squads[managers[i].id] },
    });
    expectOk(r, `save team ${i}`);
    assert.ok(r.payload.cost <= 1000, 'squad is inside budget');
  }
  console.log('  9 managers saved a squad, 1 did not');

  // ---- validation actually rejects bad squads ----
  const overBudget = players.filter((p) => p.position === 3).slice(0, 15)
    .map((p, i) => ({ element: p.id, slot: i + 1, is_captain: i === 0, is_vice: i === 1 }));
  const rejected = await call(team, {
    method: 'POST', token: managers[0].token, body: { league: leagueId, picks: overBudget },
  });
  assert.strictEqual(rejected.statusCode, 400, 'an illegal squad is rejected');
  assert.ok(rejected.payload.error.length > 5, 'and says why');
  console.log(`  illegal squad rejected: "${rejected.payload.error}"`);

  // ---- the round is played ----
  await lib.sql`update gameweeks set finished = true, data_checked = true,
                deadline = ${new Date(Date.now() - 3600e3).toISOString()} where id = 1`;
  for (const p of players) {
    // Deterministic but varied: some blanks so auto-subs get exercised.
    const blanked = p.id % 11 === 0;
    await lib.sql`
      insert into live_points (gw, element, points, minutes)
      values (1, ${p.id}, ${blanked ? 0 : (p.id * 3) % 14}, ${blanked ? 0 : 90})`;
  }

  const settled = expectOk(await call(settle, { query: { secret: 'test-secret' } }), 'settle');
  assert.ok(settled.settled.length >= 1, 'something settled');
  console.log('  gameweek 1 settled');

  // ---- results are sane ----
  const table = expectOk(await call(league, { token: managers[0].token, query: { id: String(leagueId) } }), 'league');
  assert.strictEqual(table.table.length, 10, 'everyone appears');

  const played = table.table.filter((r) => r.played === 1);
  assert.strictEqual(played.length, 9, 'the manager who never submitted has no result');

  const placements = played.map((r) => r.total).sort((a, b) => b - a);
  assert.strictEqual(placements[0], 9, 'winner takes N where N is the field that played');
  assert.strictEqual(placements[placements.length - 1], 1, 'last place still scores 1');
  assert.strictEqual(placements.filter((p) => p === 0).length, 0, 'nobody scores zero under flat');
  console.log(`  placement points ran ${placements[0]} down to ${placements[placements.length - 1]}, no zeros`);

  const winners = table.honours.filter((h) => h.gw === 1);
  assert.strictEqual(winners.length, 1, 'exactly one winner of the week');
  console.log(`  winner of gameweek 1: ${winners[0].name} on ${winners[0].score}`);

  // ---- settling twice must not double anything ----
  await call(settle, { query: { secret: 'test-secret', gw: '1' } });
  const again = expectOk(await call(league, { token: managers[0].token, query: { id: String(leagueId) } }), 'league again');
  assert.deepStrictEqual(
    again.table.map((r) => r.total).sort(),
    table.table.map((r) => r.total).sort(),
    're-settling changes nothing'
  );
  const penalties = await lib.sql`select count(*)::int as n from ledger where kind = 'penalty'`;
  assert.strictEqual(penalties[0].n, 1, 'exactly one penalty after settling twice');
  console.log('  re-settling is idempotent, penalty charged once');

  // ---- the pot ----
  const pot = expectOk(await call(ledger, { token: managers[0].token, query: { id: String(leagueId) } }), 'ledger');
  assert.strictEqual(pot.is_admin, true, 'creator is the admin');
  assert.strictEqual(pot.rows.length, 10);
  assert.strictEqual(pot.totals.pot, 10 * 10 + 2, 'ten buy-ins plus one penalty');

  const loser = pot.rows.find((r) => Number(r.penalties) > 0);
  assert.ok(loser, 'someone was charged');
  assert.strictEqual(Number(loser.outstanding), 12, 'buy-in plus penalty');
  console.log(`  pot holds ${pot.totals.pot}; ${loser.name} owes ${loser.outstanding}`);

  // ---- only the admin can settle a balance ----
  const notAdmin = await call(ledger, {
    method: 'POST', token: managers[5].token,
    body: { league: leagueId, manager_id: loser.manager_id, amount: 12, kind: 'payment' },
  });
  assert.strictEqual(notAdmin.statusCode, 403, 'a member cannot clear a debt');

  expectOk(await call(ledger, {
    method: 'POST', token: managers[0].token,
    body: { league: leagueId, manager_id: loser.manager_id, amount: 12, kind: 'payment' },
  }), 'admin logs payment');

  const afterPay = expectOk(await call(ledger, { token: managers[0].token, query: { id: String(leagueId) } }), 'ledger after');
  const settledRow = afterPay.rows.find((r) => r.manager_id === loser.manager_id);
  assert.strictEqual(Number(settledRow.outstanding), 0, 'balance cleared');
  console.log('  non-admin blocked; admin payment cleared the balance');

  // ---- next round carries the forgetful manager's team over ----
  await lib.sql`update gameweeks set finished = true, data_checked = true,
                deadline = ${new Date(Date.now() - 60e3).toISOString()} where id = 2`;
  for (const p of players) {
    await lib.sql`insert into live_points (gw, element, points, minutes)
                  values (2, ${p.id}, ${(p.id * 5) % 12}, 90)`;
  }
  expectOk(await call(settle, { query: { secret: 'test-secret', gw: '2' } }), 'settle gw2');

  const rolled = await lib.sql`
    select count(*)::int as n from entries where gw = 2 and auto_rolled = true`;
  assert.strictEqual(rolled[0].n, 9, "everyone who played gw1 got last week's team carried over");
  console.log('  9 teams auto-carried into gameweek 2; nobody scored zero for forgetting');

  // ---- season penalty fires only when the season is complete ----
  const seasonCharge = await lib.sql`select count(*)::int as n from ledger where kind = 'season_penalty'`;
  assert.strictEqual(seasonCharge[0].n, 1, 'both gameweeks done, so the season penalty landed');
  console.log('  season penalty charged once, after the final round');

  console.log('\nEnd-to-end test passed.');
  await db.close();
})().catch((e) => {
  console.error('\nEnd-to-end test FAILED:\n', e);
  process.exit(1);
});
