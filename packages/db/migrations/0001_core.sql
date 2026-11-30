-- Phase 1: the four core tables from docs/GUIDE.md "Database schema".
create extension if not exists postgis;

create table companies (
  id          bigint generated always as identity primary key,
  name        text not null,
  slug        text not null unique,          -- used in URLs
  domain      text unique,                   -- acme.com, the dedupe key for companies
  logo_url    text,
  yc_batch    text,                          -- 'W24', null when not YC
  created_at  timestamptz not null default now()
);

create table sources (
  id                    bigint generated always as identity primary key,
  company_id            bigint references companies(id),  -- null for job boards
  kind                  text not null check (kind in ('ats','board','custom')),
  provider              text not null,       -- 'greenhouse', 'workday', 'remoteok', 'jsonld'
  slug                  text,                -- ATS slug; null for boards
  url                   text,                -- full board URL (Workday, custom pages)
  status                text not null default 'active' check (status in ('active','failing','dead')),
  consecutive_failures  int  not null default 0,
  last_success_at       timestamptz,
  next_fetch_at         timestamptz not null default now(),
  -- NULLS NOT DISTINCT so (greenhouse, acme, null) cannot be inserted twice.
  unique nulls not distinct (provider, slug, url)
);

create table jobs (
  id               bigint generated always as identity primary key,
  public_id        text not null unique,     -- short hash for URLs
  company_id       bigint not null references companies(id),
  source_id        bigint not null references sources(id),
  source_job_id    text not null,            -- the id the source gives the job
  title            text not null,
  description_html text not null,
  description_text text not null,
  location_text    text,
  countries        text[] not null default '{}',     -- ISO codes
  remote_scope     text not null default 'unknown'
                   check (remote_scope in ('worldwide','region','country','hybrid','onsite','unknown')),
  category         text,                     -- engineering, design, sales ...
  seniority        text,                     -- intern, junior, mid, senior, lead
  employment_type  text,
  salary_min       numeric,
  salary_max       numeric,
  salary_currency  text,
  salary_period    text,                     -- year | month | hour
  apply_url        text not null,
  attribution      text,                     -- 'Remote OK' when the source needs credit
  content_hash     text not null,            -- detects edits
  dedupe_key       text not null,            -- same job seen through two sources
  canonical_job_id bigint references jobs(id),
  posted_at        timestamptz,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  closed_at        timestamptz,              -- null = open
  search           tsvector generated always as (
                     setweight(to_tsvector('english', title), 'A') ||
                     setweight(to_tsvector('english', description_text), 'C')
                   ) stored,
  unique (source_id, source_job_id)
);

create index jobs_open_recent on jobs (posted_at desc) where closed_at is null and canonical_job_id is null;
create index jobs_search on jobs using gin (search);
create index jobs_company on jobs (company_id) where closed_at is null;
create index jobs_dedupe on jobs (dedupe_key);
create index sources_due on sources (next_fetch_at) where status <> 'dead';

create table fetch_runs (
  id           bigint generated always as identity primary key,
  source_id    bigint not null references sources(id),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  status       text not null check (status in ('ok','not_found','error')),
  http_status  int,
  jobs_found   int, jobs_new int, jobs_changed int, jobs_closed int,
  error        text
);
create index fetch_runs_source on fetch_runs (source_id, started_at desc);
