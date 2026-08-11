const { sql, ok, bad, manager, newToken, newCode, body } = require('./_lib');

// POST /api/session  { action: 'register' | 'create' | 'join' | 'me', ... }
module.exports = async function handler(req, res) {
  try {
    const b = req.method === 'POST' ? await body(req) : req.query;
    const action = b.action || 'me';
    let me = await manager(req);

    if (action === 'register') {
      const name = (b.name || '').trim();
      if (name.length < 2) return bad(res, 'Your manager name needs at least two characters.');
      const token = newToken();
      const rows = await sql`insert into managers (token, name) values (${token}, ${name}) returning *`;
      return ok(res, { manager: { id: rows[0].id, name: rows[0].name }, token });
    }

    if (!me) return bad(res, 'Not signed in', 401);

    if (action === 'settings') {
      const leagueId = Number(b.league);
      const league = (await sql`select * from leagues where id = ${leagueId}`)[0];
      if (!league) return bad(res, 'No such league.', 404);
      if (league.owner_id !== me.id) return bad(res, 'Only the league admin can change settings.', 403);

      const s = readSettings(b, league);
      const rows = await sql`
        update leagues set
          name = ${s.name}, currency = ${s.currency}, stake_unit = ${s.stakeUnit},
          buy_in = ${s.buyIn}, penalty = ${s.penalty}, season_penalty = ${s.seasonPenalty},
          scoring = ${s.scoring}, drop_worst = ${s.dropWorst}
        where id = ${leagueId} returning *`;
      return ok(res, { league: rows[0] });
    }

    if (action === 'create') {
      const s = readSettings(b, { name: `${me.name}'s league` });
      let code, rows;
      for (let i = 0; i < 6; i++) {
        code = newCode();
        rows = await sql`
          insert into leagues (code, name, owner_id, drop_worst, currency, stake_unit,
                               buy_in, penalty, season_penalty, scoring)
          values (${code}, ${s.name}, ${me.id}, ${s.dropWorst}, ${s.currency},
                  ${s.stakeUnit}, ${s.buyIn}, ${s.penalty}, ${s.seasonPenalty}, ${s.scoring})
          on conflict (code) do nothing returning *`;
        if (rows.length) break;
      }
      if (!rows.length) return bad(res, 'Could not make a join code. Try again.', 500);
      await sql`insert into league_members (league_id, manager_id) values (${rows[0].id}, ${me.id})
                on conflict do nothing`;
      return ok(res, { league: rows[0] });
    }

    if (action === 'join') {
      const code = (b.code || '').trim().toUpperCase();
      const rows = await sql`select * from leagues where code = ${code}`;
      if (!rows.length) return bad(res, 'No league with that code.', 404);
      await sql`insert into league_members (league_id, manager_id) values (${rows[0].id}, ${me.id})
                on conflict do nothing`;
      return ok(res, { league: rows[0] });
    }

    // action === 'me'
    const leagues = await sql`
      select l.*, (l.owner_id = ${me.id}) as is_admin,
             (select count(*) from league_members m where m.league_id = l.id)::int as members
      from leagues l
      join league_members lm on lm.league_id = l.id
      where lm.manager_id = ${me.id}
      order by l.created_at`;

    const gw = await sql`
      select id, name, deadline, is_current, is_next, finished from gameweeks
      where finished = false order by id limit 1`;

    return ok(res, { manager: { id: me.id, name: me.name }, leagues, next_gw: gw[0] || null });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};

const CURRENCIES = ['GBP', 'USD', 'EUR', 'ISK'];
const SCORINGS = ['flat', 'top5', 'f1'];
const money = (v) => Math.max(0, Math.min(100000, Math.round((Number(v) || 0) * 100) / 100));

function readSettings(b, existing) {
  return {
    name: (b.name || '').trim() || existing.name,
    currency: CURRENCIES.includes(b.currency) ? b.currency : existing.currency || 'GBP',
    stakeUnit: (b.stake_unit || '').trim().slice(0, 20),
    buyIn: money(b.buy_in),
    penalty: money(b.penalty),
    seasonPenalty: money(b.season_penalty),
    scoring: SCORINGS.includes(b.scoring) ? b.scoring : existing.scoring || 'flat',
    dropWorst: Math.max(0, Math.min(20, Number(b.drop_worst) || 0)),
  };
}
