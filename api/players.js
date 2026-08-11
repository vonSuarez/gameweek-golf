const { sql, ok, bad } = require('./_lib');

// GET /api/players — the whole pool in one go. It's ~700 rows, small enough to
// cache in the browser and filter client-side, which keeps picking snappy.
module.exports = async function handler(req, res) {
  try {
    const players = await sql`
      select p.id, p.web_name, p.position, p.now_cost, p.status, p.news, p.chance,
             p.total_points, p.form, p.club_id, c.short_name as club
      from players p left join clubs c on c.id = p.club_id
      order by p.now_cost desc, p.total_points desc`;

    const clubs = await sql`select id, name, short_name from clubs order by name`;

    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=3600');
    return ok(res, { players, clubs });
  } catch (err) {
    return bad(res, err.message, 500);
  }
};
