import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRegistry } from '@branchroles/adapters';
import { fakeHttp } from '@branchroles/adapters/testing';
import type { PoliteFetcher, PoliteResponse } from '@branchroles/crawler';
import { companies, sources } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { discoverSources, importYcCompanies, ycBatchCode, YC_COMPANIES_URL } from '../src/discover';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/yc-companies.json',
);

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.destroy();
});

describe('ycBatchCode', () => {
  it.each([
    ['Winter 2024', 'W24'],
    ['Summer 2025', 'S25'],
    ['Fall 2026', 'F26'],
    ['Spring 2025', 'X25'],
    ['W24', 'W24'],
    ['Unspecified', null],
    [null, null],
  ])('%s -> %s', (input, expected) => {
    expect(ycBatchCode(input)).toBe(expected);
  });
});

describe('importYcCompanies', () => {
  it('stores name, website domain and batch from the real feed shape, and is repeatable', async () => {
    const body = await readFile(FIXTURE, 'utf8');
    const http = fakeHttp([{ url: YC_COMPANIES_URL, body }]);

    const first = await importYcCompanies(t.db, http);
    // Six in the fixture: two inactive and one without a website are skipped.
    expect(first.seen).toBe(6);
    expect(first.imported + first.skipped).toBe(6);
    expect(first.imported).toBeGreaterThanOrEqual(3);

    const [gusto] = await t.db.select().from(companies).where(eq(companies.domain, 'gusto.com'));
    expect(gusto).toMatchObject({
      name: 'Gusto',
      slug: 'gusto',
      ycBatch: 'W12',
      website: 'https://gusto.com',
    });

    const second = await importYcCompanies(t.db, http);
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(0);
  });

  it('fails loudly on a shape it does not recognise', async () => {
    const http = fakeHttp([{ url: YC_COMPANIES_URL, body: '{"companies":[]}' }]);
    await expect(importYcCompanies(t.db, http)).rejects.toThrow(/Unrecognised/);
  });
});

function page(url: string, text: string, status = 200): PoliteResponse {
  return {
    status,
    text,
    contentType: 'text/html',
    etag: null,
    lastModified: null,
    url,
    blockedByRobots: false,
  };
}

describe('discoverSources', () => {
  it('finds the ATS on a careers page, confirms it against the feed and inserts the source', async () => {
    const [withAts] = await t.db
      .insert(companies)
      .values({
        name: 'Figma',
        slug: 'figma-test',
        domain: 'figma.example',
        website: 'https://figma.example',
      })
      .returning();
    const [without] = await t.db
      .insert(companies)
      .values({
        name: 'Zzyzx Qrstuv',
        slug: 'zzyzx',
        domain: 'zzyzx.example',
        website: 'https://zzyzx.example',
      })
      .returning();
    if (!withAts || !without) throw new Error('setup failed');

    const fetcher: PoliteFetcher = {
      async get(url) {
        if (url.startsWith('https://figma.example/careers')) {
          return page(url, '<a href="https://boards.greenhouse.io/figma">Open roles</a>');
        }
        if (new URL(url).pathname === '/') return page(url, '<h1>Welcome</h1>');
        return page(url, 'Not found', 404);
      },
    };
    const registry = createRegistry(
      fakeHttp([
        {
          url: 'https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true',
          fixture: 'greenhouse-figma.json',
        },
      ]),
    );

    // Only these two companies are pending: mark everything else as already checked.
    await t.db.update(companies).set({ detectCheckedAt: new Date() });
    await t.db.update(companies).set({ detectCheckedAt: null }).where(eq(companies.id, withAts.id));
    await t.db.update(companies).set({ detectCheckedAt: null }).where(eq(companies.id, without.id));

    const summary = await discoverSources({ db: t.db, fetcher, registry });
    expect(summary).toMatchObject({
      checked: 2,
      found: 1,
      notFound: 1,
      byProvider: { greenhouse: 1 },
    });

    const rows = await t.db.select().from(sources).where(eq(sources.companyId, withAts.id));
    expect(rows).toMatchObject([
      { kind: 'ats', provider: 'greenhouse', slug: 'figma', status: 'active' },
    ]);
    expect(await t.db.select().from(sources).where(eq(sources.companyId, without.id))).toEqual([]);

    // Resumable: a second run has nothing left to check.
    const again = await discoverSources({ db: t.db, fetcher, registry });
    expect(again.checked).toBe(0);
  });
});
