// Seeds 3 companies with one source each (Greenhouse, Lever, Ashby) and the bundled cities.
// Safe to run more than once.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { connect, requireDatabaseUrl, type Db } from './client';
import { loadSeedCities, upsertCities } from './geo';
import { companies, sources, type SourceKind } from './schema';

interface SeedCompany {
  name: string;
  slug: string;
  domain: string;
  website: string;
  source: { kind: SourceKind; provider: string; slug: string };
}

const SEED_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../seed/companies.json',
);

interface SeedBoard {
  provider: string;
  url: string;
  attribution: string;
}

const BOARDS_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../seed/boards.json',
);

export interface SeedResult {
  companies: number;
  sources: number;
  cities: number;
}

export async function seed(db: Db, file: string = SEED_FILE): Promise<SeedResult> {
  const rows = JSON.parse(await readFile(file, 'utf8')) as SeedCompany[];
  let sourceCount = 0;
  for (const row of rows) {
    await db
      .insert(companies)
      .values({ name: row.name, slug: row.slug, domain: row.domain, website: row.website })
      .onConflictDoNothing();
    const [company] = await db.select().from(companies).where(eq(companies.slug, row.slug));
    if (!company) throw new Error(`Seed company ${row.slug} was not written`);
    const inserted = await db
      .insert(sources)
      .values({
        companyId: company.id,
        kind: row.source.kind,
        provider: row.source.provider,
        slug: row.source.slug,
      })
      .onConflictDoNothing()
      .returning({ id: sources.id });
    sourceCount += inserted.length;
  }
  // Job boards have no company and no slug: one row each, credited on every listing.
  const boards = JSON.parse(await readFile(BOARDS_FILE, 'utf8')) as SeedBoard[];
  for (const board of boards) {
    const inserted = await db
      .insert(sources)
      .values({
        kind: 'board',
        provider: board.provider,
        url: board.url,
        attribution: board.attribution,
      })
      .onConflictDoNothing()
      .returning({ id: sources.id });
    sourceCount += inserted.length;
  }
  const cities = await upsertCities(db, await loadSeedCities());
  return { companies: rows.length, sources: sourceCount, cities };
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const handle = connect(requireDatabaseUrl(), { max: 1 });
  seed(handle.db)
    .then((r) => {
      console.log(`Seeded ${r.companies} companies, ${r.sources} new sources, ${r.cities} cities.`);
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => handle.close());
}
