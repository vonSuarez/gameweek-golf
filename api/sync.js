const { sql, fpl, ok, bad, requireSecret } = require('./_lib');

// Mirrors FPL reference data into Neon. Run nightly for players/prices, and
// every few minutes during a round for live points.
//
//   /api/sync?secret=...          -> players, prices, gameweeks
//   /api/sync?secret=...&live=1   -> live points for the current gameweek
module.exports = async function handler(req, res) {
  if (!requireSecret(req)) return bad(res, 'Bad or missing sync secret', 401);

  try {
    const doLive = req.query.live === '1' || req.query.live === 'true';
    const out = {};

    const boot = await fpl('/bootstrap-static/');

    // ---- clubs ----
    for (const t of boot.teams) {
      await sql`
        insert into clubs (id, name, short_name)
        values (${t.id}, ${t.name}, ${t.short_name})
        on conflict (id) do update set name = excluded.name, short_name = excluded.short_name`;
    }
    out.clubs = boot.teams.length;

    // ---- gameweeks ----
    for (const e of boot.events) {
      await sql`
        insert into gameweeks (id, name, deadline, is_current, is_next, finished, data_checked)
        values (${e.id}, ${e.name}, ${e.deadline_time}, ${e.is_current}, ${e.is_next},
                ${e.finished}, ${e.data_checked})
        on conflict (id) do update set
          name = excluded.name, deadline = excluded.deadline,
          is_current = excluded.is_current, is_next = excluded.is_next,
          finished = excluded.finished, data_checked = excluded.data_checked`;
    }
    out.gameweeks = boot.events.length;

    // ---- players ----
    for (const p of boot.elements) {
      await sql`
        insert into players (id, web_name, first_name, second_name, club_id, position,
                             now_cost, status, news, chance, total_points, form, updated_at)
        values (${p.id}, ${p.web_name}, ${p.first_name}, ${p.second_name}, ${p.team},
                ${p.element_type}, ${p.now_cost}, ${p.status}, ${p.news || ''},
                ${p.chance_of_playing_next_round}, ${p.total_points}, ${p.form || 0}, now())
        on conflict (id) do update set
          web_name = excluded.web_name, club_id = excluded.club_id,
          position = excluded.position, now_cost = excluded.now_cost,
          status = excluded.status, news = excluded.news, chance = excluded.chance,
          total_points = excluded.total_points, form = excluded.form, updated_at = now()`;
    }
    out.players = boot.elements.length;

    // ---- live points ----
    if (doLive) {
      const current = boot.events.find((e) => e.is_current) || boot.events.find((e) => e.is_next);
      if (current) {
        const live = await fpl(`/event/${current.id}/live/`);
        for (const el of live.elements) {
          const minutes = el.stats.minutes || 0;
          await sql`
            insert into live_points (gw, element, points, minutes)
            values (${current.id}, ${el.id}, ${el.stats.total_points || 0}, ${minutes})
            on conflict (gw, element) do update set
              points = excluded.points, minutes = excluded.minutes`;
        }
        out.live = { gw: current.id, elements: live.elements.length };
      }
    }

    return ok(res, { synced: true, ...out });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};
