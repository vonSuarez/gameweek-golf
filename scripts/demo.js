// Fills a real database with a demo league so you can click through the whole
// app immediately, instead of waiting for a real gameweek to finish.
//
//   DATABASE_URL=postgres://... node scripts/demo.js
//   DATABASE_URL=postgres://... node scripts/demo.js --wipe
//
// Requires that /api/sync has already run, so real players and prices exist.
// Prints sign-in links at the end — open one and you are that manager.

const { sql, newToken, newCode } = require('../api/_lib');
const { scoreEntry, rankRound } = require('../api/_scoring');

const NAMES = [
  'Alex', 'Bex', 'Chidi', 'Dara', 'Eve',
  'Finn', 'Greta', 'Hugo', 'Ines', 'Jonas',
];

const BASE = process.env.DEMO_BASE_URL || 'http://localhost:3000';
const WIPE = process.argv.includes('--wipe');

function pick(list, n, seed) {
  // Deterministic-ish shuffle so each manager gets a different squad.
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = (seed * (i + 7) * 2654435761) % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

function buildSquad(players, seed) {
  const need = { 1: 2, 2: 5, 3: 5, 4: 3 };
  const picks = [];
  const clubUse = {};
  let spend = 0;

  for (const pos of [1, 2, 3, 4]) {
    const pool = pick(players.filter((p) => p.position === pos && p.status === 'a'), 400, seed + pos);
    let taken = 0;
    for (const p of pool) {
      if (taken >= need[pos]) break;
      if ((clubUse[p.club_id] || 0) >= 3) continue;
      // Leave enough headroom that the last positions can still be filled.
      const remaining = 15 - picks.length - 1;
      if (spend + p.now_cost + remaining * 40 > 1000) continue;
      clubUse[p.club_id] = (clubUse[p.club_id] || 0) + 1;
      spend += p.now_cost;
      picks.push(p);
      taken++;
    }
    if (taken < need[pos]) throw new Error(`Could not fill position ${pos} — is the player table synced?`);
  }

  const at = (pos) => picks.filter((p) => p.position === pos);
  const xi = [at(1)[0], ...at(2).slice(0, 3), ...at(3).slice(0, 4), ...at(4).slice(0, 3)];
  const bench = [at(1)[1], at(2)[3], at(2)[4], at(3)[4]];

  return {
    cost: spend,
    picks: [
      ...xi.map((p, i) => ({ element: p.id, slot: i + 1, is_captain: i === 8, is_vice: i === 9 })),
      ...bench.map((p, i) => ({ element: p.id, slot: 12 + i })),
    ],
  };
}

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL first.');

  if (WIPE) {
    const old = await sql`select id from leagues where name = 'Demo League'`;
    for (const l of old) {
      await sql`delete from leagues where id = ${l.id}`;
    }
    await sql`delete from managers where name like 'Demo:%'`;
    console.log('Wiped the previous demo.');
  }

  const players = await sql`
    select id, position, now_cost, club_id, status, web_name from players`;
  if (players.length < 100) {
    throw new Error(`Only ${players.length} players in the database — run /api/sync first.`);
  }

  const gws = await sql`select id, finished, data_checked from gameweeks order by id`;
  if (!gws.length) throw new Error('No gameweeks — run /api/sync first.');

  // Use finished rounds if the season is underway; otherwise fabricate results
  // for the first three so there is something to look at in August.
  const finished = gws.filter((g) => g.finished && g.data_checked).map((g) => g.id);
  const rounds = finished.length ? finished.slice(-5) : [gws[0].id, gws[1].id, gws[2].id].filter(Boolean);
  const fabricated = finished.length === 0;

  // ---- managers ----
  const managers = [];
  for (const name of NAMES) {
    const token = newToken();
    const rows = await sql`
      insert into managers (token, name) values (${token}, ${'Demo: ' + name}) returning *`;
    managers.push({ ...rows[0] });
  }

  // ---- league ----
  const code = newCode();
  const league = (await sql`
    insert into leagues (code, name, owner_id, drop_worst, currency, stake_unit,
                         buy_in, penalty, season_penalty, scoring)
    values (${code}, 'Demo League', ${managers[0].id}, 0, 'GBP', '', 10, 2, 20, 'flat')
    returning *`)[0];

  for (const m of managers) {
    await sql`insert into league_members (league_id, manager_id) values (${league.id}, ${m.id})`;
  }

  // ---- squads and results ----
  for (const gw of rounds) {
    const live = {};
    if (fabricated) {
      for (const p of players) {
        const blank = (p.id + gw) % 9 === 0;
        live[p.id] = { points: blank ? 0 : (p.id * (gw + 3)) % 15, minutes: blank ? 0 : 90 };
        await sql`
          insert into live_points (gw, element, points, minutes)
          values (${gw}, ${p.id}, ${live[p.id].points}, ${live[p.id].minutes})
          on conflict (gw, element) do nothing`;
      }
    } else {
      const lp = await sql`select element, points, minutes from live_points where gw = ${gw}`;
      for (const r of lp) live[r.element] = { points: r.points, minutes: r.minutes };
    }

    const posOf = new Map(players.map((p) => [p.id, p.position]));
    const scored = [];

    for (const [i, m] of managers.entries()) {
      const squad = buildSquad(players, (i + 1) * 31 + gw * 7);
      await sql`
        insert into entries (league_id, manager_id, gw, picks, cost, auto_rolled)
        values (${league.id}, ${m.id}, ${gw}, ${JSON.stringify(squad.picks)}, ${squad.cost}, false)
        on conflict (league_id, manager_id, gw) do update set picks = excluded.picks`;

      const withPos = squad.picks.map((p) => ({ ...p, position: posOf.get(p.element) }));
      const s = scoreEntry(withPos, live);
      scored.push({
        manager_id: m.id,
        submitted_at: new Date(Date.now() - (10 - i) * 1000).toISOString(),
        fplPoints: s.fplPoints, captainPoints: s.captainPoints, benchPoints: s.benchPoints,
        subsMade: s.subsMade,
      });
    }

    const ranked = rankRound(scored, league.scoring);
    for (const r of ranked) {
      await sql`
        insert into results (league_id, gw, manager_id, fpl_points, captain_points,
                             bench_points, subs_made, rank, placement_points)
        values (${league.id}, ${gw}, ${r.manager_id}, ${r.fplPoints}, ${r.captainPoints},
                ${r.benchPoints}, ${r.subsMade}, ${r.rank}, ${r.placementPoints})
        on conflict (league_id, gw, manager_id) do update set
          fpl_points = excluded.fpl_points, rank = excluded.rank,
          placement_points = excluded.placement_points`;
    }

    const loser = ranked.find((r) => r.isLast);
    if (loser) {
      await sql`
        insert into ledger (league_id, manager_id, gw, kind, amount, note)
        values (${league.id}, ${loser.manager_id}, ${gw}, 'penalty', ${league.penalty},
                ${'Last place in gameweek ' + gw})
        on conflict do nothing`;
    }

    console.log(`Gameweek ${gw}: ${ranked[0].fplPoints} points won it.`);
  }

  console.log(`
Demo League is ready. Join code: ${code}
${fabricated ? 'Scores were fabricated — the season has not started yet.\n' : ''}
Open any of these to sign in as that manager. The first one is the admin, so
that is the one where the pot is editable:
`);
  managers.forEach((m, i) => {
    console.log(`  ${(m.name + (i === 0 ? ' (admin)' : '')).padEnd(22)} ${BASE}/?token=${m.token}`);
  });
  console.log(`
Run again with --wipe to clear it out.`);
})().catch((e) => {
  console.error('\nDemo seeding failed:', e.message);
  process.exit(1);
});
