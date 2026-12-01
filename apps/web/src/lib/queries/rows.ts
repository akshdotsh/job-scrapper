// Helpers for raw `db.execute(sql...)` rows. The postgres-js driver under Drizzle hands
// timestamps, numerics and bigints back as text for raw queries, so they are converted here.
import { sql, type SQL } from 'drizzle-orm';
import {
  searchJobs,
  type Db,
  type JobFilters,
  type JobListRow,
  type SearchOptions,
} from '@branchroles/db';

/** Parses Postgres timestamptz text ("2026-11-30 19:38:05.125429+00"); passes Dates through. */
export function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') return new Date(value);
  if (typeof value !== 'string') return null;
  const match = value
    .trim()
    .match(
      /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?)(\.\d+)?\s*(Z|[+-]\d{2}(?::?\d{2})?(?::\d{2})?)?)?$/i,
    );
  if (!match) {
    const fallback = new Date(value);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }
  const [, day, time = '00:00:00', fraction = '', zone = 'Z'] = match;
  const clock = time.length === 5 ? `${time}:00` : time;
  const millis = fraction ? fraction.slice(0, 4).padEnd(4, '0') : '';
  let offset = zone.toUpperCase();
  if (offset !== 'Z') {
    const sign = offset[0];
    const digits = offset.slice(1).replace(/:/g, '');
    offset = `${sign}${digits.slice(0, 2)}:${digits.slice(2, 4) || '00'}`;
  }
  const date = new Date(`${day}T${clock}${millis}${offset}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function mustDate(value: unknown): Date {
  return toDate(value) ?? new Date(0);
}

export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A text[] literal built from bound parameters (a JS array would be spread as a row). */
export function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`array[]::text[]`;
  return sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
}

export function fixJobDates<
  T extends { postedAt: unknown; firstSeenAt: unknown; lastSeenAt: unknown },
>(row: T): T & { postedAt: Date | null; firstSeenAt: Date; lastSeenAt: Date } {
  return {
    ...row,
    postedAt: toDate(row.postedAt),
    firstSeenAt: mustDate(row.firstSeenAt),
    lastSeenAt: mustDate(row.lastSeenAt),
  };
}

/** searchJobs() with its date columns as real Date objects. */
export async function findJobs(
  db: Db,
  filters: JobFilters,
  options: SearchOptions = {},
): Promise<JobListRow[]> {
  const rows = await searchJobs(db, filters, options);
  return rows.map(fixJobDates);
}
