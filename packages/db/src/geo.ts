// Cities for geocoding and the distance filter. Data: GeoNames (CC BY 4.0, geonames.org).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import type { Db } from './client';

export interface CityRow {
  id: number;
  name: string;
  asciiName: string;
  altNames: string[];
  country: string;
  admin1: string | null;
  population: number;
  lat: number;
  lon: number;
}

type SeedTuple = [number, string, string, string[], string, string, number, number, number];

const SEED_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../seed/cities.json');

/** About 640 large cities bundled with the repo, enough to run the site before a full import. */
export async function loadSeedCities(): Promise<CityRow[]> {
  const raw = JSON.parse(await readFile(SEED_FILE, 'utf8')) as SeedTuple[];
  return raw.map(([id, name, asciiName, altNames, country, admin1, population, lat, lon]) => ({
    id,
    name,
    asciiName,
    altNames,
    country,
    admin1: admin1 || null,
    population,
    lat,
    lon,
  }));
}

/** Parses one line of a GeoNames dump file (cities15000.txt and friends). */
export function parseGeoNamesLine(line: string): CityRow | null {
  const f = line.split('\t');
  if (f.length < 15) return null;
  const id = Number(f[0]);
  const lat = Number(f[4]);
  const lon = Number(f[5]);
  if (!Number.isFinite(id) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const altNames = (f[3] ?? '')
    .split(',')
    .filter((n) => n.length > 2 && n.length < 40 && /^[\x20-\x7e]+$/.test(n))
    .slice(0, 12);
  return {
    id,
    name: f[1] ?? '',
    asciiName: f[2] ?? '',
    altNames,
    country: f[8] ?? '',
    admin1: f[10] || null,
    population: Number(f[14] ?? 0) || 0,
    lat,
    lon,
  };
}

export async function upsertCities(db: Db, rows: CityRow[]): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const values = sql.join(
      chunk.map(
        (c) =>
          sql`(${c.id}, ${c.name}, ${c.asciiName}, ${sql.param(c.altNames)}::text[], ${c.country}, ${c.admin1}, ${c.population},
               ST_SetSRID(ST_MakePoint(${c.lon}, ${c.lat}), 4326)::geography)`,
      ),
      sql`, `,
    );
    await db.execute(sql`
      insert into cities (id, name, ascii_name, alt_names, country, admin1, population, point)
      values ${values}
      on conflict (id) do update set
        name = excluded.name, ascii_name = excluded.ascii_name, alt_names = excluded.alt_names,
        country = excluded.country, admin1 = excluded.admin1, population = excluded.population,
        point = excluded.point`);
    written += chunk.length;
  }
  return written;
}
