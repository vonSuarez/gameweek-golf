-- 001: league settings (currency, stake unit, scoring preset) and the pot ledger.
-- Additive only — safe to run on an existing database.

alter table leagues add column if not exists currency   text    not null default 'GBP';
alter table leagues add column if not exists stake_unit text    not null default '';      -- e.g. 'pint', 'coffee'; blank = use currency
alter table leagues add column if not exists buy_in     numeric not null default 0;
alter table leagues add column if not exists penalty    numeric not null default 0;       -- charged to last place each round
alter table leagues add column if not exists scoring    text    not null default 'flat';  -- 'flat' | 'top5' | 'f1'

-- Every line of the pot is a row. Positive amounts are owed, negative are paid.
create table if not exists ledger (
  id          serial primary key,
  league_id   int  references leagues(id)  on delete cascade,
  manager_id  int  references managers(id) on delete cascade,
  gw          int,                          -- null for buy-ins, payments, adjustments
  kind        text not null,                -- 'buy_in' | 'penalty' | 'payment' | 'adjustment'
  amount      numeric not null,
  note        text,
  created_by  int references managers(id),
  created_at  timestamptz default now()
);

-- One penalty per manager per round, however many times settle is re-run.
create unique index if not exists uniq_penalty_per_round
  on ledger (league_id, manager_id, gw)
  where kind = 'penalty';

-- One buy-in per manager per league.
create unique index if not exists uniq_buyin_per_league
  on ledger (league_id, manager_id)
  where kind = 'buy_in';

create index if not exists idx_ledger_league on ledger (league_id, manager_id);
