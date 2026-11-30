-- Phase 3-5: bookkeeping the sync safety rules and discovery need.
alter table sources
  add column empty_runs       int not null default 0,   -- consecutive suspicious empty feeds
  add column first_404_at     timestamptz,              -- start of the current 404 streak
  add column last_changed_at  timestamptz,              -- last run that added, changed or closed a job
  add column dead_reason      text,
  add column etag             text,                     -- conditional requests for custom pages
  add column last_modified    text,
  add column attribution      text,                     -- credit line for job boards
  add column created_at       timestamptz not null default now();

alter table companies
  add column website            text,
  add column description        text,
  add column opt_out            boolean not null default false,  -- removal request honoured
  add column redetect_at        timestamptz,                     -- queued for ATS re-detection
  add column detect_checked_at  timestamptz;                     -- discovery already looked at it

create index companies_redetect on companies (redetect_at) where redetect_at is not null;
