// Job search: one filter object, shared by the /jobs page, the graph explorer and alerts.
// Every filter lives in the URL, so parseJobFilters() and filtersToParams() round-trip.
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from './client';
import { PERIODS_PER_YEAR, usdPerUnit } from './fx';

export const POSTED_OPTIONS = ['24h', 'week', 'month'] as const;
export const LEVEL_OPTIONS = [
  'internship',
  'entry',
  'associate',
  'mid-senior',
  'director',
] as const;
export const REMOTE_OPTIONS = ['remote', 'hybrid', 'onsite'] as const;
export const DISTANCE_OPTIONS = [10, 25, 50, 100] as const;
export const EXPERIENCE_OPTIONS = ['0-1', '1-3', '3-5', '5-8', '8+'] as const;

export type PostedOption = (typeof POSTED_OPTIONS)[number];
export type LevelOption = (typeof LEVEL_OPTIONS)[number];
export type RemoteOption = (typeof REMOTE_OPTIONS)[number];
export type ExperienceOption = (typeof EXPERIENCE_OPTIONS)[number];

/** The filter bar's experience levels, mapped onto the `seniority` column. */
export const LEVEL_TO_SENIORITY: Record<LevelOption, string> = {
  internship: 'intern',
  entry: 'junior',
  associate: 'mid',
  'mid-senior': 'senior',
  director: 'lead',
};

export const EXPERIENCE_RANGES: Record<ExperienceOption, [number, number | null]> = {
  '0-1': [0, 1],
  '1-3': [1, 3],
  '3-5': [3, 5],
  '5-8': [5, 8],
  '8+': [8, null],
};

export interface JobFilters {
  q?: string;
  posted?: PostedOption;
  level?: LevelOption;
  /** Years of experience the visitor has. */
  exp?: ExperienceOption;
  remote?: RemoteOption;
  /** GeoNames id of the chosen city. */
  city?: number;
  /** Visitor's own position, used for distance when no city is chosen. */
  near?: { lat: number; lon: number };
  km?: number;
  salaryMin?: number;
  /** Currency of salaryMin. */
  currency?: string;
  /** ISO country code: jobs located there. */
  country?: string;
  /** ISO country code: jobs someone living there can take (local or remote without a limit). */
  hiresFrom?: string;
  category?: string;
  /** Company slug. */
  company?: string;
  yc?: boolean;
  visa?: boolean;
  /** Source provider, e.g. 'greenhouse' or 'remoteok'. */
  source?: string;
  /** Hide jobs that have been open for 60 days or more. */
  fresh?: boolean;
  /** A skill from tech_tags. */
  skill?: string;
  page?: number;
}

type ParamSource = URLSearchParams | Record<string, string | string[] | undefined>;

function read(params: ParamSource, key: string): string | undefined {
  const value = params instanceof URLSearchParams ? params.get(key) : params[key];
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.trim();
  return trimmed ? trimmed : undefined;
}

function oneOf<T extends string>(options: readonly T[], value: string | undefined): T | undefined {
  return options.find((o) => o === value);
}

function positiveInt(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,12}$/.test(value)) return undefined;
  const n = Number(value);
  return n > 0 ? n : undefined;
}

/** Reads filters from URL params. Unknown or malformed values are dropped, never thrown. */
export function parseJobFilters(params: ParamSource): JobFilters {
  const f: JobFilters = {};
  const q = read(params, 'q');
  if (q) f.q = q.slice(0, 200);
  f.posted = oneOf(POSTED_OPTIONS, read(params, 'posted'));
  f.level = oneOf(LEVEL_OPTIONS, read(params, 'level'));
  f.exp = oneOf(EXPERIENCE_OPTIONS, read(params, 'exp'));
  f.remote = oneOf(REMOTE_OPTIONS, read(params, 'remote'));
  f.city = positiveInt(read(params, 'city'));
  const near = read(params, 'near')?.match(/^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/);
  if (near) {
    const lat = Number(near[1]);
    const lon = Number(near[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) f.near = { lat, lon };
  }
  const km = positiveInt(read(params, 'km'));
  if (km && (DISTANCE_OPTIONS as readonly number[]).includes(km)) f.km = km;
  f.salaryMin = positiveInt(read(params, 'salary_min'));
  const currency = read(params, 'cur')?.toUpperCase();
  if (currency && /^[A-Z]{3}$/.test(currency)) f.currency = currency;
  const country = read(params, 'country')?.toUpperCase();
  if (country && /^[A-Z]{2}$/.test(country)) f.country = country;
  const hiresFrom = read(params, 'hires_from')?.toUpperCase();
  if (hiresFrom && /^[A-Z]{2}$/.test(hiresFrom)) f.hiresFrom = hiresFrom;
  const category = read(params, 'category')?.toLowerCase();
  if (category && /^[a-z-]{2,40}$/.test(category)) f.category = category;
  const company = read(params, 'company')?.toLowerCase();
  if (company && /^[a-z0-9-]{1,80}$/.test(company)) f.company = company;
  const source = read(params, 'source')?.toLowerCase();
  if (source && /^[a-z0-9_-]{2,40}$/.test(source)) f.source = source;
  const skill = read(params, 'skill');
  if (skill) f.skill = skill.slice(0, 60);
  if (read(params, 'yc') === '1') f.yc = true;
  if (read(params, 'visa') === '1') f.visa = true;
  if (read(params, 'fresh') === '1') f.fresh = true;
  const page = positiveInt(read(params, 'page'));
  if (page && page > 1) f.page = Math.min(page, 500);
  for (const key of Object.keys(f) as (keyof JobFilters)[]) {
    if (f[key] === undefined) delete f[key];
  }
  return f;
}

/** The inverse of parseJobFilters: a plain object ready for URLSearchParams or JSON storage. */
export function filtersToParams(f: JobFilters): Record<string, string> {
  const p: Record<string, string> = {};
  if (f.q) p.q = f.q;
  if (f.posted) p.posted = f.posted;
  if (f.level) p.level = f.level;
  if (f.exp) p.exp = f.exp;
  if (f.remote) p.remote = f.remote;
  if (f.city) p.city = String(f.city);
  if (f.near) p.near = `${f.near.lat},${f.near.lon}`;
  if (f.km) p.km = String(f.km);
  if (f.salaryMin) p.salary_min = String(f.salaryMin);
  if (f.currency) p.cur = f.currency;
  if (f.country) p.country = f.country;
  if (f.hiresFrom) p.hires_from = f.hiresFrom;
  if (f.category) p.category = f.category;
  if (f.company) p.company = f.company;
  if (f.source) p.source = f.source;
  if (f.skill) p.skill = f.skill;
  if (f.yc) p.yc = '1';
  if (f.visa) p.visa = '1';
  if (f.fresh) p.fresh = '1';
  if (f.page && f.page > 1) p.page = String(f.page);
  return p;
}

export interface JobListRow extends Record<string, unknown> {
  id: number;
  publicId: string;
  title: string;
  companyId: number;
  companyName: string;
  companySlug: string;
  companyLogoUrl: string | null;
  ycBatch: string | null;
  locationText: string | null;
  city: string | null;
  countries: string[];
  remoteScope: string;
  category: string | null;
  seniority: string | null;
  employmentType: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  techTags: string[];
  minYears: number | null;
  maxYears: number | null;
  attribution: string | null;
  provider: string;
  sourceKind: string;
  postedAt: Date | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** Distance from the chosen city or the visitor, when one was given. */
  distanceKm: number | null;
}

/** SQL for a job's upper salary figure as annual US dollars; null when it has no salary. */
export function salaryUsdSql(): SQL {
  const currencyCases = Object.entries(usdPerUnit()).map(
    ([code, rate]) => sql`when ${code} then ${rate}::numeric`,
  );
  const periodCases = Object.entries(PERIODS_PER_YEAR).map(
    ([period, n]) => sql`when ${period} then ${n}::numeric`,
  );
  return sql`(coalesce(j.salary_max, j.salary_min)
    * (case j.salary_currency ${sql.join(currencyCases, sql` `)} else null end)
    * (case coalesce(j.salary_period, 'year') ${sql.join(periodCases, sql` `)} else 1 end))`;
}

/** The point distance is measured from: the chosen city, else the visitor's position. */
function originSql(f: JobFilters): SQL | null {
  if (f.city) return sql`(select point from cities where id = ${f.city})`;
  if (f.near) return sql`ST_SetSRID(ST_MakePoint(${f.near.lon}, ${f.near.lat}), 4326)::geography`;
  return null;
}

/**
 * WHERE conditions for a filter set, over aliases j (jobs), c (companies) and s (sources).
 * Always limits to open, canonical jobs of companies that have not opted out.
 */
export function jobConditions(f: JobFilters): SQL[] {
  const where: SQL[] = [
    sql`j.closed_at is null`,
    sql`j.canonical_job_id is null`,
    sql`c.opt_out = false`,
  ];

  if (f.q) where.push(sql`j.search @@ websearch_to_tsquery('english', ${f.q})`);

  if (f.posted) {
    const interval = { '24h': '24 hours', week: '7 days', month: '30 days' }[f.posted];
    where.push(sql`coalesce(j.posted_at, j.first_seen_at) >= now() - ${interval}::interval`);
  }

  if (f.level) where.push(sql`j.seniority = ${LEVEL_TO_SENIORITY[f.level]}`);

  if (f.exp) {
    // The job's range must overlap the visitor's. Jobs that state no years stay in.
    const [lo, hi] = EXPERIENCE_RANGES[f.exp];
    where.push(sql`(j.min_years is null or j.min_years <= ${hi ?? 99})`);
    where.push(sql`(j.max_years is null or j.max_years >= ${lo})`);
  }

  if (f.remote === 'remote') {
    where.push(sql`j.remote_scope in ('worldwide', 'region', 'country')`);
  } else if (f.remote === 'hybrid') {
    where.push(sql`j.remote_scope = 'hybrid'`);
  } else if (f.remote === 'onsite') {
    where.push(sql`j.remote_scope = 'onsite'`);
  }

  const origin = originSql(f);
  if (origin && f.km) {
    // Remote-only jobs have no point and ignore the distance filter.
    where.push(sql`(
      j.remote_scope in ('worldwide', 'region', 'country')
      or exists (
        select 1 from job_locations l
        where l.job_id = j.id and ST_DWithin(l.point, ${origin}, ${f.km * 1000})
      ))`);
  } else if (f.city) {
    // A city without a distance means "in this city".
    where.push(sql`exists (
      select 1 from job_locations l
      where l.job_id = j.id and ST_DWithin(l.point, ${origin}, 25000)
    )`);
  }

  if (f.salaryMin) {
    const rate = usdPerUnit()[f.currency ?? 'USD'] ?? 1;
    where.push(sql`${salaryUsdSql()} >= ${f.salaryMin * rate}`);
  }

  if (f.country) where.push(sql`${f.country} = any(j.countries)`);

  if (f.hiresFrom) {
    where.push(sql`(
      (j.remote_scope not in ('worldwide', 'region', 'country') and ${f.hiresFrom} = any(j.countries))
      or (j.remote_scope in ('worldwide', 'region', 'country')
          and (cardinality(j.country_limit) = 0 or ${f.hiresFrom} = any(j.country_limit))
          and (j.remote_scope = 'worldwide' or cardinality(j.countries) = 0
               or ${f.hiresFrom} = any(j.countries)))
    )`);
  }

  if (f.category) where.push(sql`j.category = ${f.category}`);
  if (f.company) where.push(sql`c.slug = ${f.company}`);
  if (f.yc) where.push(sql`c.yc_batch is not null`);
  if (f.visa) where.push(sql`j.visa_sponsorship = true`);
  if (f.source) where.push(sql`s.provider = ${f.source}`);
  if (f.fresh) where.push(sql`j.first_seen_at >= now() - interval '60 days'`);
  if (f.skill) where.push(sql`${f.skill} = any(j.tech_tags)`);

  return where;
}

const FROM = sql`from jobs j
  join companies c on c.id = j.company_id
  join sources s on s.id = j.source_id`;

export const JOBS_PAGE_SIZE = 25;

export interface SearchOptions {
  limit?: number;
  offset?: number;
  /** Only jobs first seen after this moment (alerts). */
  firstSeenAfter?: Date;
}

export async function searchJobs(
  db: Db,
  f: JobFilters,
  options: SearchOptions = {},
): Promise<JobListRow[]> {
  const limit = Math.min(options.limit ?? JOBS_PAGE_SIZE, 200);
  const offset = options.offset ?? ((f.page ?? 1) - 1) * limit;
  const where = jobConditions(f);
  if (options.firstSeenAfter) {
    where.push(sql`j.first_seen_at > ${options.firstSeenAfter.toISOString()}::timestamptz`);
  }
  const origin = originSql(f);
  const distance = origin
    ? sql`(select round(min(ST_Distance(l.point, ${origin})) / 1000)::int
           from job_locations l where l.job_id = j.id and l.point is not null)`
    : sql`null::int`;
  const order = f.q
    ? sql`ts_rank(j.search, websearch_to_tsquery('english', ${f.q})) desc,
          coalesce(j.posted_at, j.first_seen_at) desc, j.id desc`
    : sql`coalesce(j.posted_at, j.first_seen_at) desc, j.id desc`;

  const rows = await db.execute<JobListRow>(sql`
    select
      j.id::int as "id", j.public_id as "publicId", j.title as "title",
      c.id::int as "companyId", c.name as "companyName", c.slug as "companySlug",
      c.logo_url as "companyLogoUrl", c.yc_batch as "ycBatch",
      j.location_text as "locationText",
      (select l.city from job_locations l
        where l.job_id = j.id and l.city is not null order by l.id limit 1) as "city",
      j.countries as "countries", j.remote_scope as "remoteScope", j.category as "category",
      j.seniority as "seniority", j.employment_type as "employmentType",
      j.salary_min::float8 as "salaryMin", j.salary_max::float8 as "salaryMax",
      j.salary_currency as "salaryCurrency", j.salary_period as "salaryPeriod",
      j.tech_tags as "techTags", j.min_years as "minYears", j.max_years as "maxYears",
      j.attribution as "attribution", s.provider as "provider", s.kind as "sourceKind",
      j.posted_at as "postedAt", j.first_seen_at as "firstSeenAt", j.last_seen_at as "lastSeenAt",
      ${distance} as "distanceKm"
    ${FROM}
    where ${sql.join(where, sql` and `)}
    order by ${order}
    limit ${limit} offset ${offset}`);
  return [...rows];
}

export async function countJobs(db: Db, f: JobFilters): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as n ${FROM} where ${sql.join(jobConditions(f), sql` and `)}`,
  );
  return rows[0]?.n ?? 0;
}

export interface CitySuggestion extends Record<string, unknown> {
  id: number;
  name: string;
  country: string;
  admin1: string | null;
}

/** Type-ahead for the City pill: prefix match on name or an alternate name, biggest first. */
export async function suggestCities(db: Db, prefix: string, limit = 8): Promise<CitySuggestion[]> {
  const needle = prefix.trim().toLowerCase();
  if (needle.length < 2) return [];
  const like = `${needle.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await db.execute<CitySuggestion>(sql`
    select id::int as "id", name as "name", country as "country", admin1 as "admin1"
    from cities
    where lower(ascii_name) like ${like} or lower(name) like ${like}
       or exists (select 1 from unnest(alt_names) a where lower(a) like ${like})
    order by population desc
    limit ${limit}`);
  return [...rows];
}

export async function getCity(db: Db, id: number): Promise<CitySuggestion | null> {
  const rows = await db.execute<CitySuggestion>(sql`
    select id::int as "id", name as "name", country as "country", admin1 as "admin1"
    from cities where id = ${id}`);
  return rows[0] ?? null;
}
