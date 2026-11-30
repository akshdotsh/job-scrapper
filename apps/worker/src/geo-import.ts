// `pnpm worker geo:import`: loads the full GeoNames cities table (about 34,000 cities with a
// population over 15,000) for geocoding and the distance filter. The repo ships a 640-city
// seed list; this replaces it with the complete one. Data: geonames.org, CC BY 4.0.
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { parseGeoNamesLine, upsertCities, type CityRow, type Db } from '@branchroles/db';

export const GEONAMES_URL = 'https://download.geonames.org/export/dump/cities15000.zip';

export function parseGeoNamesDump(text: string): CityRow[] {
  const rows: CityRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = parseGeoNamesLine(line);
    if (row && row.country && row.asciiName) rows.push(row);
  }
  return rows;
}

export async function importGeoNames(
  db: Db,
  options: { file?: string; url?: string; fetch?: typeof fetch } = {},
): Promise<number> {
  let text: string;
  if (options.file) {
    const buffer = await readFile(options.file);
    text = options.file.endsWith('.zip') ? unzipFirstText(buffer) : buffer.toString('utf8');
  } else {
    const doFetch = options.fetch ?? globalThis.fetch;
    const res = await doFetch(options.url ?? GEONAMES_URL);
    if (!res.ok) throw new Error(`GeoNames download failed: HTTP ${res.status}`);
    text = unzipFirstText(new Uint8Array(await res.arrayBuffer()));
  }
  return upsertCities(db, parseGeoNamesDump(text));
}

function unzipFirstText(zip: Uint8Array): string {
  const files = unzipSync(zip);
  const name = Object.keys(files).find((f) => f.endsWith('.txt'));
  const data = name ? files[name] : undefined;
  if (!data) throw new Error('The GeoNames archive contains no .txt file');
  return new TextDecoder('utf-8').decode(data);
}
