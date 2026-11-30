-- Phase 6 + 9: site features. Single-user private tool, so there is no users table.
create table saved_searches (
  id          bigint generated always as identity primary key,
  name        text not null,
  query       jsonb not null,                -- the same filter object the /jobs URL carries
  channel     text not null default 'email' check (channel in ('email','none')),
  created_at  timestamptz not null default now(),
  last_run_at timestamptz
);

create table alerts_sent (
  id               bigint generated always as identity primary key,
  saved_search_id  bigint not null references saved_searches(id) on delete cascade,
  job_id           bigint not null references jobs(id) on delete cascade,
  sent_at          timestamptz not null default now(),
  unique (saved_search_id, job_id)
);

create table company_submissions (
  id          bigint generated always as identity primary key,
  name        text not null,
  website     text not null,
  status      text not null default 'pending' check (status in ('pending','accepted','rejected')),
  provider    text,
  slug        text,
  note        text,
  created_at  timestamptz not null default now()
);

create table out_clicks (
  id          bigint generated always as identity primary key,
  job_id      bigint not null references jobs(id) on delete cascade,
  clicked_at  timestamptz not null default now()
);
create index out_clicks_job on out_clicks (job_id);

create table saved_jobs (
  job_id    bigint primary key references jobs(id) on delete cascade,
  saved_at  timestamptz not null default now()
);
