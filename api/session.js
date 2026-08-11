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

    if (action === 'create') {
      const name = (b.name || '').trim() || `${me.name}'s league`;
      const dropWorst = Math.max(0, Math.min(20, Number(b.drop_worst) || 0));
      let code, rows;
      for (let i = 0; i < 6; i++) {
        code = newCode();
        rows = await sql`
          insert into leagues (code, name, owner_id, drop_worst)
          values (${code}, ${name}, ${me.id}, ${dropWorst})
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
      select l.*, (select count(*) from league_members m where m.league_id = l.id)::int as members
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
