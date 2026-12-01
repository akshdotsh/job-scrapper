// Row builders for the database tests. Everything goes through plain SQL so the tests see
// exactly what the worker would have written.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';

let counter = 0;

export function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}${String(counter).padStart(6, '0')}`;
}

export async function addCompany(
  db: Db,
  input: { name: string; slug: string; ycBatch?: string | null; optOut?: boolean },
): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    insert into companies (name, slug, domain, website, yc_batch, opt_out)
    values (${input.name}, ${input.slug}, ${`${input.slug}.example`},
      ${`https://${input.slug}.example`}, ${input.ycBatch ?? null}, ${input.optOut ?? false})
    returning id::int as "id"`);
  return rows[0]!.id;
}

export async function addSource(
  db: Db,
  input: {
    companyId: number | null;
    provider?: string;
    kind?: 'ats' | 'board' | 'custom';
    slug: string;
    status?: 'active' | 'failing' | 'dead';
    consecutiveFailures?: number;
    lastSuccessAt?: Date | null;
    attribution?: string | null;
  },
): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    insert into sources (company_id, kind, provider, slug, status, consecutive_failures,
      last_success_at, attribution)
    values (${input.companyId}, ${input.kind ?? 'ats'}, ${input.provider ?? 'greenhouse'},
      ${input.slug}, ${input.status ?? 'active'}, ${input.consecutiveFailures ?? 0},
      ${input.lastSuccessAt ? input.lastSuccessAt.toISOString() : null}::timestamptz,
      ${input.attribution ?? null})
    returning id::int as "id"`);
  return rows[0]!.id;
}

export interface JobInput {
  companyId: number;
  sourceId: number;
  title: string;
  publicId?: string;
  techTags?: string[];
  category?: string | null;
  seniority?: string | null;
  remoteScope?: string;
  countries?: string[];
  countryLimit?: string[];
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  locationText?: string | null;
  attribution?: string | null;
  canonicalJobId?: number | null;
  firstSeenAt?: Date;
  lastSeenAt?: Date;
  postedAt?: Date | null;
  closedAt?: Date | null;
  applyUrl?: string;
  descriptionHtml?: string;
  /** Geocoded location: adds a job_locations row with a point. */
  location?: { city: string; country: string; lat: number; lon: number };
}

export async function addJob(db: Db, input: JobInput): Promise<{ id: number; publicId: string }> {
  const publicId = input.publicId ?? nextId('job');
  const tags = input.techTags ?? [];
  const array = (values: string[]) =>
    values.length === 0
      ? sql`array[]::text[]`
      : sql`array[${sql.join(
          values.map((v) => sql`${v}`),
          sql`, `,
        )}]::text[]`;
  const now = new Date();
  const html = input.descriptionHtml ?? `<p>${input.title} role.</p>`;
  const rows = await db.execute<{ id: number }>(sql`
    insert into jobs (public_id, company_id, source_id, source_job_id, title, description_html,
      description_text, location_text, countries, remote_scope, category, seniority,
      salary_min, salary_max, salary_currency, salary_period, apply_url, attribution,
      content_hash, dedupe_key, canonical_job_id, posted_at, first_seen_at, last_seen_at,
      closed_at, tech_tags, country_limit)
    values (${publicId}, ${input.companyId}, ${input.sourceId}, ${publicId}, ${input.title},
      ${html}, ${`${input.title} role.`}, ${input.locationText ?? null},
      ${array(input.countries ?? [])}, ${input.remoteScope ?? 'onsite'},
      ${input.category === undefined ? 'engineering' : input.category}, ${input.seniority ?? null},
      ${input.salaryMin ?? null}, ${input.salaryMax ?? null}, ${input.salaryCurrency ?? null},
      ${input.salaryPeriod ?? null},
      ${input.applyUrl ?? `https://jobs.example/apply/${publicId}?gh_src=abc`},
      ${input.attribution ?? null}, ${`hash-${publicId}`}, ${`dedupe-${publicId}`},
      ${input.canonicalJobId ?? null},
      ${input.postedAt ? input.postedAt.toISOString() : null}::timestamptz,
      ${(input.firstSeenAt ?? now).toISOString()}::timestamptz,
      ${(input.lastSeenAt ?? now).toISOString()}::timestamptz,
      ${input.closedAt ? input.closedAt.toISOString() : null}::timestamptz,
      ${array(tags)}, ${array(input.countryLimit ?? [])})
    returning id::int as "id"`);
  const id = rows[0]!.id;
  if (input.location) {
    await db.execute(sql`
      insert into job_locations (job_id, city, country, point)
      values (${id}, ${input.location.city}, ${input.location.country},
        ST_SetSRID(ST_MakePoint(${input.location.lon}, ${input.location.lat}), 4326)::geography)`);
  }
  return { id, publicId };
}

export async function addCity(
  db: Db,
  input: { id: number; name: string; country: string; lat: number; lon: number },
): Promise<void> {
  await db.execute(sql`
    insert into cities (id, name, ascii_name, country, population, point)
    values (${input.id}, ${input.name}, ${input.name}, ${input.country}, 1000000,
      ST_SetSRID(ST_MakePoint(${input.lon}, ${input.lat}), 4326)::geography)`);
}

export const BENGALURU = {
  id: 1277333,
  name: 'Bengaluru',
  country: 'IN',
  lat: 12.9716,
  lon: 77.5937,
};

/** A point roughly `km` kilometres north of Bengaluru's centre. */
export function northOfBengaluru(km: number) {
  return { city: 'Bengaluru', country: 'IN', lat: BENGALURU.lat + km / 111.2, lon: BENGALURU.lon };
}

export const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
export const daysAgo = (d: number) => hoursAgo(d * 24);
