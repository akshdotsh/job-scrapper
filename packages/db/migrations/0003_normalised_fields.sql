-- Phase 4 + 6b: fields the normaliser fills, and geocoded locations for the distance filter.
alter table jobs
  add column department        text,
  add column tech_tags         text[] not null default '{}',
  add column visa_sponsorship  boolean,       -- true = offered, false = explicitly not, null = not stated
  add column country_limit     text[] not null default '{}',  -- ISO codes the posting restricts hiring to
  add column limit_evidence    text,          -- the quoted phrase behind the two flags above
  add column salary_text       text,          -- as written by the company
  add column min_years         int,           -- experience range parsed from the description
  add column max_years         int;

create index jobs_tech_tags on jobs using gin (tech_tags);
create index jobs_countries on jobs using gin (countries);

-- GeoNames cities (cities15000 import, or the bundled seed list).
create table cities (
  id          bigint primary key,            -- geonameid
  name        text not null,
  ascii_name  text not null,
  alt_names   text[] not null default '{}',
  country     text not null,                 -- ISO 3166-1 alpha-2
  admin1      text,
  population  bigint not null default 0,
  point       geography(Point,4326) not null
);
create index cities_name on cities (lower(ascii_name));
create index cities_point on cities using gist (point);

create table job_locations (
  id       bigint generated always as identity primary key,
  job_id   bigint not null references jobs(id) on delete cascade,
  city     text,
  country  text,
  point    geography(Point,4326),            -- null when only the country is known
  unique nulls not distinct (job_id, city, country)
);
create index job_locations_point on job_locations using gist (point);
create index job_locations_job on job_locations (job_id);
create index job_locations_city on job_locations (lower(city));

-- Geocoding and LLM results, cached so unchanged input is never processed twice.
create table geocode_cache (
  key      text primary key,                 -- normalised location string
  city_id  bigint references cities(id),
  city     text,
  country  text
);

create table llm_cache (
  kind        text not null,                 -- 'normalise', 'extract', 'score' ...
  key         text not null,                 -- content_hash or page hash
  value       jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (kind, key)
);
