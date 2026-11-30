// Job detail, similar roles and the small writes that hang off a job (save, out-click).
import { sql } from 'drizzle-orm';
import type { Db, JobListRow } from '@branchroles/db';
import { fixJobDates, textArray, toDate } from './rows';

export interface JobDetail extends JobListRow {
  descriptionHtml: string;
  applyUrl: string;
  department: string | null;
  salaryText: string | null;
  visaSponsorship: boolean | null;
  countryLimit: string[];
  limitEvidence: string | null;
  closedAt: Date | null;
  canonicalJobId: number | null;
  companyWebsite: string | null;
  companyDomain: string | null;
  companyOptOut: boolean;
  /** Open, canonical roles at the same company (this one included while it is open). */
  companyOpenRoles: number;
  saved: boolean;
}

const DETAIL_COLUMNS = sql`
  j.id::int as "id", j.public_id as "publicId", j.title as "title",
  c.id::int as "companyId", c.name as "companyName", c.slug as "companySlug",
  c.logo_url as "companyLogoUrl", c.yc_batch as "ycBatch",
  c.website as "companyWebsite", c.domain as "companyDomain", c.opt_out as "companyOptOut",
  j.location_text as "locationText",
  (select l.city from job_locations l
    where l.job_id = j.id and l.city is not null order by l.id limit 1) as "city",
  j.countries as "countries", j.remote_scope as "remoteScope", j.category as "category",
  j.seniority as "seniority", j.employment_type as "employmentType",
  j.salary_min::float8 as "salaryMin", j.salary_max::float8 as "salaryMax",
  j.salary_currency as "salaryCurrency", j.salary_period as "salaryPeriod",
  j.salary_text as "salaryText",
  j.tech_tags as "techTags", j.min_years as "minYears", j.max_years as "maxYears",
  j.attribution as "attribution", s.provider as "provider", s.kind as "sourceKind",
  j.posted_at as "postedAt", j.first_seen_at as "firstSeenAt", j.last_seen_at as "lastSeenAt",
  j.closed_at as "closedAt", j.canonical_job_id::int as "canonicalJobId",
  j.description_html as "descriptionHtml", j.apply_url as "applyUrl",
  j.department as "department", j.visa_sponsorship as "visaSponsorship",
  j.country_limit as "countryLimit", j.limit_evidence as "limitEvidence",
  null::int as "distanceKm",
  (select count(*)::int from jobs o
    where o.company_id = j.company_id and o.closed_at is null
      and o.canonical_job_id is null) as "companyOpenRoles",
  exists (select 1 from saved_jobs sj where sj.job_id = j.id) as "saved"`;

const DETAIL_FROM = sql`from jobs j
  join companies c on c.id = j.company_id
  join sources s on s.id = j.source_id`;

function fixDetail(row: JobDetail): JobDetail {
  return { ...fixJobDates(row), closedAt: toDate(row.closedAt) };
}

/** Any job by its public id: open or closed, canonical or duplicate. The page decides. */
export async function getJobByPublicId(db: Db, publicId: string): Promise<JobDetail | null> {
  const rows = await db.execute<JobDetail>(
    sql`select ${DETAIL_COLUMNS} ${DETAIL_FROM} where j.public_id = ${publicId} limit 1`,
  );
  return rows[0] ? fixDetail(rows[0]) : null;
}

export async function getJobById(db: Db, id: number): Promise<JobDetail | null> {
  const rows = await db.execute<JobDetail>(
    sql`select ${DETAIL_COLUMNS} ${DETAIL_FROM} where j.id = ${id} limit 1`,
  );
  return rows[0] ? fixDetail(rows[0]) : null;
}

/** A job that may be shown in a preview pane: open, canonical, company not opted out. */
export async function getOpenJob(db: Db, publicId: string): Promise<JobDetail | null> {
  const job = await getJobByPublicId(db, publicId);
  if (!job || job.closedAt || job.canonicalJobId !== null || job.companyOptOut) return null;
  return job;
}

export interface SimilarJob extends Record<string, unknown> {
  publicId: string;
  title: string;
  companyName: string;
  companySlug: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  remoteScope: string;
  sharedTags: number;
}

/** Open roles in the same category, the ones sharing the most tech tags first. */
export async function getSimilarJobs(
  db: Db,
  job: Pick<JobDetail, 'id' | 'category' | 'techTags'>,
  limit = 3,
): Promise<SimilarJob[]> {
  const tags = textArray(job.techTags);
  const sameCategory = job.category
    ? sql`j.category = ${job.category}`
    : sql`j.tech_tags && ${tags}`;
  const rows = await db.execute<SimilarJob>(sql`
    select j.public_id as "publicId", j.title as "title",
      c.name as "companyName", c.slug as "companySlug",
      j.salary_min::float8 as "salaryMin", j.salary_max::float8 as "salaryMax",
      j.salary_currency as "salaryCurrency", j.salary_period as "salaryPeriod",
      j.remote_scope as "remoteScope",
      (select count(*)::int from unnest(j.tech_tags) t where t = any(${tags})) as "sharedTags"
    from jobs j join companies c on c.id = j.company_id
    where j.closed_at is null and j.canonical_job_id is null and c.opt_out = false
      and j.id <> ${job.id} and ${sameCategory}
    order by "sharedTags" desc, coalesce(j.posted_at, j.first_seen_at) desc, j.id desc
    limit ${limit}`);
  return [...rows];
}

/** Credit lines of the hidden duplicates of a canonical job ("Also listed on Remote OK"). */
export async function getAlsoListedOn(db: Db, jobId: number): Promise<string[]> {
  const rows = await db.execute<{ name: string }>(sql`
    select distinct coalesce(j.attribution, s.attribution) as "name"
    from jobs j join sources s on s.id = j.source_id
    where j.canonical_job_id = ${jobId} and coalesce(j.attribution, s.attribution) is not null
    order by 1`);
  return rows.map((r) => r.name);
}

/** Saves the job when it is not saved, removes it when it is. Returns the new state. */
export async function toggleSavedJob(db: Db, publicId: string): Promise<boolean | null> {
  const found = await db.execute<{ id: number; saved: boolean }>(sql`
    select j.id::int as "id",
      exists (select 1 from saved_jobs sj where sj.job_id = j.id) as "saved"
    from jobs j where j.public_id = ${publicId}`);
  const job = found[0];
  if (!job) return null;
  if (job.saved) {
    await db.execute(sql`delete from saved_jobs where job_id = ${job.id}`);
    return false;
  }
  await db.execute(
    sql`insert into saved_jobs (job_id) values (${job.id}) on conflict (job_id) do nothing`,
  );
  return true;
}

export interface OutTarget extends Record<string, unknown> {
  id: number;
  applyUrl: string;
  optOut: boolean;
}

export async function getOutTarget(db: Db, publicId: string): Promise<OutTarget | null> {
  const rows = await db.execute<OutTarget>(sql`
    select j.id::int as "id", j.apply_url as "applyUrl", c.opt_out as "optOut"
    from jobs j join companies c on c.id = j.company_id
    where j.public_id = ${publicId} limit 1`);
  return rows[0] ?? null;
}

export async function recordOutClick(db: Db, jobId: number): Promise<void> {
  await db.execute(sql`insert into out_clicks (job_id) values (${jobId})`);
}

/**
 * Closed more than 30 days ago: the job page answers 410 Gone. Returns false for open jobs,
 * recently closed jobs and ids we have never seen (those are a 404, decided by the page).
 */
export async function isJobGone(db: Db, publicId: string): Promise<boolean> {
  const rows = await db.execute<{ gone: boolean }>(sql`
    select (closed_at is not null and closed_at < now() - interval '30 days') as "gone"
    from jobs where public_id = ${publicId} limit 1`);
  return rows[0]?.gone === true;
}

export const GONE_AFTER_DAYS = 30;

export function closedLongAgo(closedAt: Date | null, now: Date = new Date()): boolean {
  if (!closedAt) return false;
  return now.getTime() - closedAt.getTime() > GONE_AFTER_DAYS * 24 * 60 * 60 * 1000;
}
