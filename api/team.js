const { sql, ok, bad, manager, body } = require('./_lib');
const { validateSquad, BUDGET } = require('./_entries');

// GET  /api/team?league=1        -> your squad for the open round
// POST /api/team  { league, picks }
module.exports = async function handler(req, res) {
  try {
    const me = await manager(req);
    if (!me) return bad(res, 'Not signed in', 401);

    const openGw = (await sql`
      select id, name, deadline from gameweeks
      where deadline > now() order by id limit 1`)[0];

    if (req.method === 'GET') {
      const leagueId = Number(req.query.league);
      if (!leagueId) return bad(res, 'Which league?');

      // Show the open round if there is one, otherwise the last round played.
      const gw = openGw
        ? openGw.id
        : (await sql`select id from gameweeks order by id desc limit 1`)[0].id;

      const entry = (await sql`
        select picks, cost, auto_rolled, submitted_at from entries
        where league_id = ${leagueId} and manager_id = ${me.id} and gw = ${gw}`)[0];

      // Nothing saved yet for the open round? Offer last round's team as a
      // starting point rather than an empty pitch.
      let carried = null;
      if (!entry) {
        carried = (await sql`
          select picks, gw from entries
          where league_id = ${leagueId} and manager_id = ${me.id}
          order by gw desc limit 1`)[0] || null;
      }

      return ok(res, {
        gw,
        deadline: openGw ? openGw.deadline : null,
        locked: !openGw,
        entry: entry || null,
        carried,
        budget: BUDGET,
      });
    }

    if (req.method === 'POST') {
      const b = await body(req);
      const leagueId = Number(b.league);
      if (!leagueId) return bad(res, 'Which league?');
      if (!openGw) return bad(res, 'The deadline has passed. Your last team stands for this round.');

      const isMember = (await sql`
        select 1 from league_members where league_id = ${leagueId} and manager_id = ${me.id}`)[0];
      if (!isMember) return bad(res, 'You are not in that league.', 403);

      const players = await sql`select id, position, now_cost, club_id, web_name from players`;
      const problem = validateSquad(b.picks, players);
      if (problem) return bad(res, problem);

      const byId = new Map(players.map((p) => [p.id, p]));
      const cost = b.picks.reduce((sum, p) => sum + byId.get(p.element).now_cost, 0);

      await sql`
        insert into entries (league_id, manager_id, gw, picks, cost, auto_rolled)
        values (${leagueId}, ${me.id}, ${openGw.id}, ${JSON.stringify(b.picks)}, ${cost}, false)
        on conflict (league_id, manager_id, gw) do update set
          picks = excluded.picks, cost = excluded.cost,
          auto_rolled = false, submitted_at = now()`;

      return ok(res, { saved: true, gw: openGw.id, cost });
    }

    return bad(res, 'Use GET or POST', 405);
  } catch (err) {
    return bad(res, err.message, 500);
  }
};
