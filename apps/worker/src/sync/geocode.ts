// Turns the normaliser's parsed locations into job_locations rows with coordinates, using the
// local GeoNames cities table. Lookups are cached by normalised string (geocode_cache).
import { sql } from 'drizzle-orm';
import type { ParsedLocation } from '@branchroles/normalizer';
import type { DbLike } from './types';

interface Geocoded {
  cityId: number | null;
  city: string | null;
  country: string | null;
}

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

/** Replaces a job's locations. Remote-only jobs simply end up with no point. */
export async function writeJobLocations(
  db: DbLike,
  jobId: number,
  locations: ParsedLocation[],
): Promise<void> {
  await db.execute(sql`delete from job_locations where job_id = ${jobId}`);
  const seen = new Set<string>();
  for (const loc of locations) {
    if (!loc.city && !loc.country) continue;
    const g = await geocode(db, loc);
    const key = `${g.city ?? ''}|${g.country ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await db.execute(sql`
      insert into job_locations (job_id, city, country, point)
      values (${jobId}, ${g.city}, ${g.country},
              ${g.cityId === null ? sql`null` : sql`(select point from cities where id = ${g.cityId})`})
      on conflict do nothing`);
  }
}
