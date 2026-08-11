-- 002: optional season-end penalty, and a clearer split between the two kinds.
--
-- Both penalties default to zero. A league that never touches them never sees
-- a pot at all — stakes are something an admin opts into, not a feature of the
-- game.

alter table leagues add column if not exists season_penalty numeric not null default 0;

-- One season penalty per manager per league, however often settlement re-runs.
create unique index if not exists uniq_season_penalty
  on ledger (league_id, manager_id)
  where kind = 'season_penalty';
