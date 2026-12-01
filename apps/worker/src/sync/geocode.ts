// Turns the normaliser's parsed locations into job_locations rows with coordinates, using the
// local GeoNames cities table. Lookups are cached by normalised string (geocode_cache).
import { sql } from 'drizzle-orm';
import type { ParsedLocation } from '@branchroles/normalizer';
import type { DbLike } from './types';

type Geocoded = {
  cityId: number | null;
  city: string | null;
  country: string | null;
};

const memo = new Map<string, Geocoded>();

function cacheKey(loc: ParsedLocation): string {
  return `${(loc.city ?? '').trim().toLowerCase()}|${(loc.country ?? '').toUpperCase()}`;
}

/** Test hook: the in-process memo outlives a dropped test database. */
export function clearGeocodeMemo(): void {
  memo.clear();
}

export async function geocode(db: DbLike, loc: ParsedLocation): Promise<Geocoded> {
  const key = cacheKey(loc);
  const remembered = memo.get(key);
  if (remembered) return remembered;

  if (!loc.city) {
    const result = { cityId: null, city: null, country: loc.country };
    memo.set(key, result);
    return result;
  }

  const cached = await db.execute<{
    cityId: number | null;
    city: string | null;
    country: string | null;
  }>(
    sql`select city_id::int as "cityId", city as "city", country as "country"
        from geocode_cache where key = ${key}`,
  );
  if (cached[0]) {
    memo.set(key, cached[0]);
    return cached[0];
  }

  const name = loc.city.trim().toLowerCase();
  const countryFilter = loc.country ? sql`and country = ${loc.country.toUpperCase()}` : sql``;
  const rows = await db.execute<{ id: number; name: string; country: string }>(sql`
    select id::int as "id", name as "name", country as "country"
    from cities
    where (lower(ascii_name) = ${name} or lower(name) = ${name}
           or exists (select 1 from unnest(alt_names) a where lower(a) = ${name}))
      ${countryFilter}
    order by population desc
    limit 1`);
  const hit = rows[0];
  const result: Geocoded = hit
    ? { cityId: hit.id, city: hit.name, country: hit.country }
    : { cityId: null, city: loc.city.trim(), country: loc.country };

  await db.execute(sql`
    insert into geocode_cache (key, city_id, city, country)
    values (${key}, ${result.cityId}, ${result.city}, ${result.country})
    on conflict (key) do nothing`);
  memo.set(key, result);
  return result;
}

/** Resolves many locations with one cache read; only strings never seen before cost more. */
async function geocodeMany(db: DbLike, locations: ParsedLocation[]): Promise<void> {
  const pending = new Map<string, ParsedLocation>();
  for (const loc of locations) {
    const key = cacheKey(loc);
    if (memo.has(key) || pending.has(key)) continue;
    if (!loc.city) memo.set(key, { cityId: null, city: null, country: loc.country });
    else pending.set(key, loc);
  }
  const keys = [...pending.keys()];
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const rows = await db.execute<Geocoded & { key: string }>(sql`
      select key as "key", city_id::int as "cityId", city as "city", country as "country"
      from geocode_cache
      where key in (${sql.join(
        chunk.map((k) => sql`${k}`),
        sql`, `,
      )})`);
    for (const row of rows) {
      memo.set(row.key, { cityId: row.cityId, city: row.city, country: row.country });
      pending.delete(row.key);
    }
  }
  for (const loc of pending.values()) await geocode(db, loc);
}

export interface JobLocationsInput {
  jobId: number;
  locations: ParsedLocation[];
}

/**
 * Writes the locations of many jobs in a handful of statements, so a sync against a remote
 * database is not one round trip per row. `replace` first clears the jobs' existing rows
 * (changed jobs); new jobs have none. Remote-only jobs simply end up with no point.
 */
export async function writeJobLocationsBatch(
  db: DbLike,
  items: JobLocationsInput[],
  replace: boolean,
): Promise<void> {
  if (items.length === 0) return;
  if (replace) {
    for (let i = 0; i < items.length; i += 1000) {
      const ids = items.slice(i, i + 1000).map((item) => item.jobId);
      await db.execute(
        sql`delete from job_locations where job_id in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    }
  }

  await geocodeMany(
    db,
    items.flatMap((item) => item.locations.filter((loc) => loc.city || loc.country)),
  );

  const rows: { jobId: number; g: Geocoded }[] = [];
  for (const item of items) {
    const seen = new Set<string>();
    for (const loc of item.locations) {
      if (!loc.city && !loc.country) continue;
      const g = memo.get(cacheKey(loc));
      if (!g) continue;
      const key = `${g.city ?? ''}|${g.country ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ jobId: item.jobId, g });
    }
  }

  for (let i = 0; i < rows.length; i += 500) {
    const values = sql.join(
      rows
        .slice(i, i + 500)
        .map(
          ({ jobId, g }) =>
            sql`(${jobId}::bigint, ${g.city}::text, ${g.country}::text, ${g.cityId}::bigint)`,
        ),
      sql`, `,
    );
    await db.execute(sql`
      insert into job_locations (job_id, city, country, point)
      select v.job_id, v.city, v.country, c.point
      from (values ${values}) as v(job_id, city, country, city_id)
      left join cities c on c.id = v.city_id
      on conflict do nothing`);
  }
}
