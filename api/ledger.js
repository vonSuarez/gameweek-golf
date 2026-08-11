const { sql, ok, bad, manager, body } = require('./_lib');

const SYMBOLS = { GBP: '£', USD: '$', EUR: '€', ISK: 'kr' };

// GET  /api/ledger?id=1              -> the pot, one row per manager
// POST /api/ledger  { league, manager_id, kind, amount, note }   (admin only)
//        kind: 'payment' | 'adjustment'
module.exports = async function handler(req, res) {
  try {
    const me = await manager(req);
    if (!me) return bad(res, 'Not signed in', 401);

    const leagueId = Number(req.method === 'POST' ? (await peek(req)).league : req.query.id);
    if (!leagueId) return bad(res, 'Which league?');

    const league = (await sql`select * from leagues where id = ${leagueId}`)[0];
    if (!league) return bad(res, 'No such league.', 404);

    const isMember = (await sql`
      select 1 from league_members where league_id = ${leagueId} and manager_id = ${me.id}`)[0];
    if (!isMember) return bad(res, 'You are not in that league.', 403);

    const isAdmin = league.owner_id === me.id;

    // ---------- admin writes ----------
    if (req.method === 'POST') {
      if (!isAdmin) return bad(res, 'Only the league admin can settle the pot.', 403);
      const b = await body(req);
      const kind = b.kind === 'adjustment' ? 'adjustment' : 'payment';
      const amount = Number(b.amount);
      if (!Number.isFinite(amount) || amount === 0) return bad(res, 'Enter an amount.');

      // A payment reduces what is owed, so it is stored negative.
      const signed = kind === 'payment' ? -Math.abs(amount) : amount;

      await sql`
        insert into ledger (league_id, manager_id, gw, kind, amount, note, created_by)
        values (${leagueId}, ${Number(b.manager_id)}, null, ${kind}, ${signed},
                ${b.note || null}, ${me.id})`;

      return ok(res, { logged: true });
    }

    // ---------- read ----------
    // Buy-ins are materialised lazily so that changing the buy-in mid-season
    // doesn't silently rewrite everybody's history.
    if (Number(league.buy_in) > 0) {
      const members = await sql`select manager_id from league_members where league_id = ${leagueId}`;
      for (const m of members) {
        await sql`
          insert into ledger (league_id, manager_id, gw, kind, amount, note)
          values (${leagueId}, ${m.manager_id}, null, 'buy_in', ${league.buy_in}, 'Season buy-in')
          on conflict do nothing`;
      }
    }

    const rows = await sql`
      select m.id as manager_id, m.name,
        coalesce(sum(l.amount) filter (where l.kind = 'buy_in'), 0)     as buy_in,
        coalesce(sum(l.amount) filter (where l.kind in ('penalty','season_penalty')), 0) as penalties,
        coalesce(count(*)      filter (where l.kind = 'penalty'), 0)    as penalty_count,
        coalesce(sum(l.amount) filter (where l.kind = 'season_penalty'), 0) as season_penalty,
        coalesce(sum(l.amount) filter (where l.kind = 'adjustment'), 0) as adjustments,
        coalesce(-sum(l.amount) filter (where l.kind = 'payment'), 0)   as paid,
        coalesce(sum(l.amount), 0)                                      as outstanding
      from managers m
      join league_members lm on lm.manager_id = m.id and lm.league_id = ${leagueId}
      left join ledger l on l.manager_id = m.id and l.league_id = ${leagueId}
      group by m.id, m.name
      order by outstanding desc, m.name`;

    const history = await sql`
      select l.id, l.manager_id, m.name, l.gw, l.kind, l.amount, l.note, l.created_at
      from ledger l join managers m on m.id = l.manager_id
      where l.league_id = ${leagueId}
      order by l.created_at desc limit 60`;

    const pot = rows.reduce((s, r) => s + Number(r.buy_in) + Number(r.penalties), 0);
    const collected = rows.reduce((s, r) => s + Number(r.paid), 0);

    return ok(res, {
      league: {
        id: league.id, name: league.name,
        currency: league.currency,
        symbol: league.stake_unit ? '' : SYMBOLS[league.currency] || '',
        stake_unit: league.stake_unit,
        buy_in: Number(league.buy_in),
        penalty: Number(league.penalty),
        season_penalty: Number(league.season_penalty),
        has_stakes: Number(league.buy_in) > 0 || Number(league.penalty) > 0
                    || Number(league.season_penalty) > 0,
        scoring: league.scoring,
      },
      is_admin: isAdmin,
      me: me.id,
      rows, history,
      totals: { pot, collected, outstanding: pot - collected },
    });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};

// Read the body without consuming it twice.
async function peek(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  req.body = raw ? JSON.parse(raw) : {};
  return req.body;
}
