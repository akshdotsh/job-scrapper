-- Phase 5: the YC directory flags companies that are hiring. Discovery checks those first,
-- so the limited number of companies checked per run goes where sources are most likely.
alter table companies add column hiring_hint boolean not null default false;
create index companies_discovery on companies (hiring_hint desc, id) where detect_checked_at is null;
