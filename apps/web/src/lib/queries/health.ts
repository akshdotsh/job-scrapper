// /admin/health: reads fetch_runs, sources and jobs.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';
import { toDate } from './rows';

export interface StatusCount extends Record<string, unknown> {
  status: string;
  sources: number;
}

export async function getSourcesByStatus(db: Db): Promise<StatusCount[]> {
  const rows = await db.execute<StatusCount>(sql`
    select status as "status", count(*)::int as "sources"
    from sources group by status order by status`);
  return [...rows];
}

export interface DayCount extends Record<string, unknown> {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  added: number;
  closed: number;
}

/** Jobs first seen and jobs closed per UTC day, oldest first, days with nothing included. */
export async function getDailyJobCounts(db: Db, days = 14): Promise<DayCount[]> {
  const rows = await db.execute<DayCount>(sql`
    with days as (
      select generate_series(
        (now() at time zone 'UTC')::date - ${days - 1}::int,
        (now() at time zone 'UTC')::date,
        interval '1 day')::date as d
    )
    select to_char(days.d, 'YYYY-MM-DD') as "day",
      (select count(*)::int from jobs j
        where j.canonical_job_id is null
          and (j.first_seen_at at time zone 'UTC')::date = days.d) as "added",
      (select count(*)::int from jobs j
        where j.canonical_job_id is null
          and (j.closed_at at time zone 'UTC')::date = days.d) as "closed"
    from days
    order by days.d`);
  return [...rows];
}

export interface FailingSource {
  id: number;
  provider: string;
  slug: string | null;
  url: string | null;
  status: string;
  companyName: string | null;
  consecutiveFailures: number;
  lastSuccessAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
}

/** Sources that are failing, the longest-broken first, with their latest error. */
export async function getFailingSources(db: Db, limit = 20): Promise<FailingSource[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select s.id::int as "id", s.provider as "provider", s.slug as "slug", s.url as "url",
      s.status as "status", c.name as "companyName",
      s.consecutive_failures as "consecutiveFailures", s.last_success_at as "lastSuccessAt",
      r.error as "lastError", r.started_at as "lastErrorAt"
    from sources s
    left join companies c on c.id = s.company_id
    left join lateral (
      select coalesce(fr.error, 'HTTP ' || fr.http_status::text, fr.status) as error, fr.started_at
      from fetch_runs fr
      where fr.source_id = s.id and fr.status <> 'ok'
      order by fr.started_at desc, fr.id desc
      limit 1
    ) r on true
    where s.consecutive_failures > 0 or s.status <> 'active'
    order by s.consecutive_failures desc, s.last_success_at asc nulls first, s.id
    limit ${limit}`);
  return rows.map((r) => ({
    id: r.id as number,
    provider: r.provider as string,
    slug: (r.slug as string | null) ?? null,
    url: (r.url as string | null) ?? null,
    status: r.status as string,
    companyName: (r.companyName as string | null) ?? null,
    consecutiveFailures: r.consecutiveFailures as number,
    lastSuccessAt: toDate(r.lastSuccessAt),
    lastError: (r.lastError as string | null) ?? null,
    lastErrorAt: toDate(r.lastErrorAt),
  }));
}

export interface HealthTotals {
  openJobs: number;
  /** Open jobs 24 hours ago, derived from first_seen_at and closed_at. */
  openJobsYesterday: number;
  totalJobs: number;
  companies: number;
  sources: number;
  runsLastDay: number;
  failedRunsLastDay: number;
  lastRunAt: Date | null;
}

export async function getHealthTotals(db: Db): Promise<HealthTotals> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select
      (select count(*)::int from jobs
        where canonical_job_id is null and closed_at is null) as "openJobs",
      (select count(*)::int from jobs
        where canonical_job_id is null
          and first_seen_at <= now() - interval '1 day'
          and (closed_at is null or closed_at > now() - interval '1 day')) as "openJobsYesterday",
      (select count(*)::int from jobs) as "totalJobs",
      (select count(*)::int from companies where opt_out = false) as "companies",
      (select count(*)::int from sources) as "sources",
      (select count(*)::int from fetch_runs
        where started_at > now() - interval '1 day') as "runsLastDay",
      (select count(*)::int from fetch_runs
        where started_at > now() - interval '1 day' and status <> 'ok') as "failedRunsLastDay",
      (select max(started_at) from fetch_runs) as "lastRunAt"`);
  const r = rows[0] ?? {};
  return {
    openJobs: (r.openJobs as number | undefined) ?? 0,
    openJobsYesterday: (r.openJobsYesterday as number | undefined) ?? 0,
    totalJobs: (r.totalJobs as number | undefined) ?? 0,
    companies: (r.companies as number | undefined) ?? 0,
    sources: (r.sources as number | undefined) ?? 0,
    runsLastDay: (r.runsLastDay as number | undefined) ?? 0,
    failedRunsLastDay: (r.failedRunsLastDay as number | undefined) ?? 0,
    lastRunAt: toDate(r.lastRunAt),
  };
}

export interface OpenJobsDrop {
  /** Fraction lost since yesterday, 0 when the count held or grew. */
  fraction: number;
  /** True when more than 10% of open jobs went in a day: an adapter broke, not the market. */
  alarm: boolean;
}

export function openJobsDrop(now: number, yesterday: number): OpenJobsDrop {
  if (yesterday <= 0 || now >= yesterday) return { fraction: 0, alarm: false };
  const fraction = (yesterday - now) / yesterday;
  return { fraction, alarm: fraction > 0.1 };
}
