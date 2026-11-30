// Company list and company page queries.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';

export interface CompanyRow extends Record<string, unknown> {
  id: number;
  name: string;
  slug: string;
  domain: string | null;
  website: string | null;
  logoUrl: string | null;
  ycBatch: string | null;
  description: string | null;
  openRoles: number;
}

export const COMPANIES_PAGE_SIZE = 50;

export interface CompanyListFilters {
  q?: string;
  yc?: boolean;
  page?: number;
}

function companyWhere(f: CompanyListFilters) {
  const where = [sql`c.opt_out = false`];
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(sql`c.name ilike ${like}`);
  }
  if (f.yc) where.push(sql`c.yc_batch is not null`);
  return sql.join(where, sql` and `);
}

const OPEN_ROLES = sql`(select count(*)::int from jobs j
  where j.company_id = c.id and j.closed_at is null and j.canonical_job_id is null)`;

export async function listCompanies(db: Db, f: CompanyListFilters): Promise<CompanyRow[]> {
  const offset = ((f.page ?? 1) - 1) * COMPANIES_PAGE_SIZE;
  const rows = await db.execute<CompanyRow>(sql`
    select c.id::int as "id", c.name as "name", c.slug as "slug", c.domain as "domain",
      c.website as "website", c.logo_url as "logoUrl", c.yc_batch as "ycBatch",
      c.description as "description", ${OPEN_ROLES} as "openRoles"
    from companies c
    where ${companyWhere(f)}
    order by "openRoles" desc, lower(c.name), c.id
    limit ${COMPANIES_PAGE_SIZE} offset ${offset}`);
  return [...rows];
}

export async function countCompanies(db: Db, f: CompanyListFilters): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as "n" from companies c where ${companyWhere(f)}`,
  );
  return rows[0]?.n ?? 0;
}

export async function getCompanyBySlug(db: Db, slug: string): Promise<CompanyRow | null> {
  const rows = await db.execute<CompanyRow>(sql`
    select c.id::int as "id", c.name as "name", c.slug as "slug", c.domain as "domain",
      c.website as "website", c.logo_url as "logoUrl", c.yc_batch as "ycBatch",
      c.description as "description", ${OPEN_ROLES} as "openRoles"
    from companies c
    where c.slug = ${slug} and c.opt_out = false
    limit 1`);
  return rows[0] ?? null;
}

export interface TrendWeek extends Record<string, unknown> {
  /** Monday of the week, YYYY-MM-DD. */
  weekStart: string;
  jobs: number;
}

/** Jobs first seen per week over the last 90 days (13 weeks), oldest first, empty weeks included. */
export async function getHiringTrend(db: Db, companyId: number): Promise<TrendWeek[]> {
  const rows = await db.execute<TrendWeek>(sql`
    with weeks as (
      select generate_series(
        date_trunc('week', now() - interval '84 days'),
        date_trunc('week', now()),
        interval '7 days') as w
    )
    select to_char(weeks.w, 'YYYY-MM-DD') as "weekStart",
      (select count(*)::int from jobs j
        where j.company_id = ${companyId} and j.canonical_job_id is null
          and j.first_seen_at >= weeks.w and j.first_seen_at < weeks.w + interval '7 days') as "jobs"
    from weeks
    order by weeks.w`);
  return [...rows];
}

export interface TagCount extends Record<string, unknown> {
  tag: string;
  jobs: number;
}

/** The company's tech stack: the most common tech tags across its open roles. */
export async function getTechStack(db: Db, companyId: number, limit = 15): Promise<TagCount[]> {
  const rows = await db.execute<TagCount>(sql`
    select t as "tag", count(*)::int as "jobs"
    from jobs j cross join lateral unnest(j.tech_tags) t
    where j.company_id = ${companyId} and j.closed_at is null and j.canonical_job_id is null
    group by t
    order by count(*) desc, t
    limit ${limit}`);
  return [...rows];
}
