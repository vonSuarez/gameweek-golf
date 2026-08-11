-- Umferðaleikurinn / working title: gameweek-golf
-- Neon Postgres schema

create table if not exists managers (
  id          serial primary key,
  token       text unique not null,          -- random, stored in browser localStorage
  name        text not null,
  created_at  timestamptz default now()
);

create table if not exists leagues (
  id          serial primary key,
  code        text unique not null,          -- join code, e.g. "KV7Q2M"
  name        text not null,
  owner_id    int references managers(id),
  season      text not null default '2026/27',
  drop_worst  int  not null default 0,       -- 0 = all rounds count; 12 = best 26 of 38
  created_at  timestamptz default now()
);

create table if not exists league_members (
  league_id   int references leagues(id) on delete cascade,
  manager_id  int references managers(id) on delete cascade,
  joined_at   timestamptz default now(),
  primary key (league_id, manager_id)
);

-- ---------- mirrored FPL reference data ----------

create table if not exists clubs (
  id          int primary key,
  name        text,
  short_name  text
);

create table if not exists players (
  id          int primary key,               -- FPL element id
  web_name    text,
  first_name  text,
  second_name text,
  club_id     int,
  position    int,                           -- 1 GK, 2 DEF, 3 MID, 4 FWD
  now_cost    int,                           -- tenths of a million (55 = 5.5)
  status      text,                          -- a=available, i=injured, d=doubt, s=susp, u=unavailable
  news        text,
  chance      int,                           -- chance of playing next round, %
  total_points int default 0,
  form        numeric default 0,
  updated_at  timestamptz default now()
);

create table if not exists gameweeks (
  id            int primary key,             -- FPL event id
  name          text,
  deadline      timestamptz,
  is_current    bool default false,
  is_next       bool default false,
  finished      bool default false,
  data_checked  bool default false
);

create table if not exists live_points (
  gw       int,
  element  int,
  points   int default 0,
  minutes  int default 0,
  primary key (gw, element)
);

-- ---------- the game ----------

create table if not exists entries (
  id           serial primary key,
  league_id    int references leagues(id) on delete cascade,
  manager_id   int references managers(id) on delete cascade,
  gw           int not null,
  picks        jsonb not null,               -- [{element, slot:1..15, is_captain, is_vice}]
  cost         int not null,                 -- sum of now_cost at save time
  auto_rolled  bool default false,           -- carried over because nothing was submitted
  submitted_at timestamptz default now(),
  unique (league_id, manager_id, gw)
);

create table if not exists results (
  league_id        int references leagues(id) on delete cascade,
  gw               int not null,
  manager_id       int references managers(id) on delete cascade,
  fpl_points       int not null,             -- the raw round score, e.g. 74
  captain_points   int not null,             -- tiebreak 1
  bench_points     int not null,             -- tiebreak 2
  subs_made        int default 0,
  rank             int not null,
  placement_points int not null,             -- the only thing that carries forward
  settled_at       timestamptz default now(),
  primary key (league_id, gw, manager_id)
);

create index if not exists idx_entries_league_gw on entries (league_id, gw);
create index if not exists idx_results_league on results (league_id);
create index if not exists idx_players_pos on players (position, now_cost desc);
