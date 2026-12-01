import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { is, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, schema, seed } from '../src/index';
import { createTestDb, type TestDb } from '../src/testing';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.destroy();
});

describe('migrations', () => {
  it('create every table the guide names', async () => {
    const rows = await t.sql<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'public'`;
    const names = rows.map((r) => r.table_name);
    for (const table of [
      'companies',
      'sources',
      'jobs',
      'fetch_runs',
      'job_locations',
      'cities',
      'saved_searches',
      'alerts_sent',
      'company_submissions',
      'profile',
      'contacts',
      'applications',
      'suppression',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('create every index from the guide', async () => {
    const rows = await t.sql<{ indexname: string }[]>`
      select indexname from pg_indexes where schemaname = 'public'`;
    const names = rows.map((r) => r.indexname);
    for (const index of [
      'jobs_open_recent',
      'jobs_search',
      'jobs_company',
      'jobs_dedupe',
      'sources_due',
      'job_locations_point',
    ]) {
      expect(names).toContain(index);
    }
  });

  it('are idempotent: a second run applies nothing', async () => {
    const again = await migrate(t.url);
    expect(again.applied).toEqual([]);
    expect(again.skipped.length).toBeGreaterThanOrEqual(5);
  });

  it('match the Drizzle schema column for column', async () => {
    const tables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => is(v, PgTable));
    expect(tables.length).toBeGreaterThanOrEqual(17);
    for (const table of tables) {
      const config = getTableConfig(table);
      const rows = await t.sql<{ column_name: string }[]>`
        select column_name from information_schema.columns
        where table_schema = 'public' and table_name = ${config.name}`;
      const actual = rows.map((r) => r.column_name).sort();
      const declared = config.columns.map((c) => c.name).sort();
      expect(declared, `columns of ${config.name}`).toEqual(actual);
    }
  });
});

describe('seed', () => {
  it('inserts 3 companies with one source each plus the job boards, and is repeatable', async () => {
    const first = await seed(t.db);
    // Three company ATS sources plus the five job boards.
    expect(first).toMatchObject({ companies: 3, sources: 8 });
    expect(first.cities).toBeGreaterThan(500);

    const second = await seed(t.db);
    expect(second.sources).toBe(0);

    const providers = await t.db
      .select({ provider: schema.sources.provider })
      .from(schema.sources)
      .orderBy(schema.sources.provider);
    expect(providers.map((p) => p.provider)).toEqual([
      'arbeitnow',
      'ashby',
      'greenhouse',
      'hackernews',
      'jobicy',
      'lever',
      'remoteok',
      'weworkremotely',
    ]);
  });

  it('refuses a duplicate source even when url is null', async () => {
    await expect(
      t.db.insert(schema.sources).values({ kind: 'ats', provider: 'greenhouse', slug: 'figma' }),
    ).rejects.toThrow();
  });
});

describe('generated search column', () => {
  it('finds a job by a word in its title', async () => {
    const [company] = await t.db.select().from(schema.companies).limit(1);
    const [source] = await t.db.select().from(schema.sources).limit(1);
    if (!company || !source) throw new Error('seed missing');
    await t.db.insert(schema.jobs).values({
      publicId: 'abc123',
      companyId: company.id,
      sourceId: source.id,
      sourceJobId: '1',
      title: 'Senior Backend Engineer',
      descriptionHtml: '<p>Build payment systems in Go.</p>',
      descriptionText: 'Build payment systems in Go.',
      applyUrl: 'https://example.com/apply',
      contentHash: 'h',
      dedupeKey: 'd',
    });
    const hits = await t.db.execute<{ title: string }>(
      sql`select title from jobs where search @@ websearch_to_tsquery('english', 'backend engineer')`,
    );
    expect(hits.map((h) => h.title)).toEqual(['Senior Backend Engineer']);
  });

  it('computes distance between two seeded cities with PostGIS', async () => {
    const rows = await t.db.execute<{ km: number }>(sql`
      select round(ST_Distance(a.point, b.point) / 1000)::int as km
      from cities a, cities b
      where a.ascii_name = 'Bengaluru' and b.ascii_name = 'Hyderabad' and b.country = 'IN'`);
    expect(rows[0]?.km).toBeGreaterThan(450);
    expect(rows[0]?.km).toBeLessThan(550);
  });
});
