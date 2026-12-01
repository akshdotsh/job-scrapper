// Integration tests for `pnpm worker sync` against Postgres, using a fake adapter.
// The first seven cases are the ones the guide's Phase 3 prompt lists.
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FeedShapeError, HttpError } from '@branchroles/adapters';
import { CrawlStopError, CustomGiveUpError, SourceNotModified } from '@branchroles/crawler';
import { companies, contacts, fetchRuns, jobs, seed, sources, type Source } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { clearGeocodeMemo } from '../src/sync/geocode';
import { runSync, syncSource } from '../src/sync/pipeline';
import type { SyncDeps } from '../src/sync/types';
import {
  fakeRegistry,
  fakeSource,
  manyJobs,
  rawJob,
  stubNormalize,
  type FakeSource,
} from './helpers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let t: TestDb;
let ats: FakeSource;
let board: FakeSource;
let deps: SyncDeps;
let clock: Date;
let companyId: number;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  clearGeocodeMemo();
  await seed(t.db); // cities, for geocoding
  ats = fakeSource('fakeats');
  board = fakeSource('fakeboard', 'board', 'Fake Board');
  deps = {
    db: t.db,
    registry: fakeRegistry(ats, board),
    normalize: stubNormalize,
    now: () => clock,
  };
});

afterAll(async () => {
  await t.destroy();
});

beforeEach(() => {
  clock = new Date('2026-12-01T06:00:00.000Z');
  ats.answer = [];
  board.answer = [];
});

/** A fresh company with one ATS source, so tests do not see each other's jobs. */
async function newSource(): Promise<Source> {
  n += 1;
  const [company] = await t.db
    .insert(companies)
    .values({ name: `Acme ${n}`, slug: `acme-${n}`, domain: `acme${n}.com` })
    .returning();
  if (!company) throw new Error('no company');
  companyId = company.id;
  const [source] = await t.db
    .insert(sources)
    .values({ companyId: company.id, kind: 'ats', provider: 'fakeats', slug: `acme-${n}` })
    .returning();
  if (!source) throw new Error('no source');
  return source;
}

async function reload(source: Source): Promise<Source> {
  const [row] = await t.db.select().from(sources).where(eq(sources.id, source.id));
  if (!row) throw new Error('source vanished');
  return row;
}

async function jobsOf(source: Source) {
  return t.db.select().from(jobs).where(eq(jobs.sourceId, source.id)).orderBy(jobs.sourceJobId);
}

async function runsOf(source: Source) {
  return t.db
    .select()
    .from(fetchRuns)
    .where(eq(fetchRuns.sourceId, source.id))
    .orderBy(fetchRuns.id);
}

/** Runs one sync against the freshest copy of the source row, like the real picker does. */
async function sync(source: Source) {
  return syncSource(deps, await reload(source));
}

describe('sync: the cases the guide requires', () => {
  it('first run inserts', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b'), rawJob('c')];
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ status: 'ok', found: 3, added: 3, changed: 0, closed: 0 });
    const rows = await jobsOf(source);
    expect(rows.map((r) => r.sourceJobId)).toEqual(['a', 'b', 'c']);
    expect(rows.every((r) => r.closedAt === null && r.canonicalJobId === null)).toBe(true);
    expect(rows[0]?.publicId).toMatch(/^[a-z0-9]{8,16}$/);
    expect(new Set(rows.map((r) => r.publicId)).size).toBe(3);
  });

  it('identical second run changes nothing', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);
    const before = await jobsOf(source);

    clock = new Date(clock.getTime() + 6 * HOUR);
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ status: 'ok', found: 2, added: 0, changed: 0, closed: 0 });
    const after = await jobsOf(source);
    expect(after.map((r) => [r.id, r.contentHash, r.firstSeenAt.toISOString()])).toEqual(
      before.map((r) => [r.id, r.contentHash, r.firstSeenAt.toISOString()]),
    );
    // Hash same: only last_seen_at moves.
    expect(after.every((r) => r.lastSeenAt.getTime() === clock.getTime())).toBe(true);
    const runs = await runsOf(source);
    expect(runs[1]).toMatchObject({ jobsNew: 0, jobsChanged: 0, jobsClosed: 0 });
  });

  it('edited job updates', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);
    const [before] = await jobsOf(source);

    ats.answer = [rawJob('a', { descriptionHtml: '<p>Now with a new team.</p>' }), rawJob('b')];
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ added: 0, changed: 1, closed: 0 });
    const [after] = await jobsOf(source);
    expect(after?.id).toBe(before?.id);
    expect(after?.descriptionText).toBe('Now with a new team.');
    expect(after?.contentHash).not.toBe(before?.contentHash);
  });

  it('missing job closes', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);

    ats.answer = [rawJob('a')];
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ added: 0, changed: 0, closed: 1 });
    const rows = await jobsOf(source);
    expect(rows.find((r) => r.sourceJobId === 'a')?.closedAt).toBeNull();
    expect(rows.find((r) => r.sourceJobId === 'b')?.closedAt?.getTime()).toBe(clock.getTime());
  });

  it('failed fetch closes nothing', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);

    ats.answer = new HttpError(503, 'https://feed.example.com');
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ status: 'error', httpStatus: 503, closed: 0 });
    expect((await jobsOf(source)).every((r) => r.closedAt === null)).toBe(true);
    expect(await reload(source)).toMatchObject({ consecutiveFailures: 1, status: 'active' });
    const runs = await runsOf(source);
    expect(runs.at(-1)).toMatchObject({ status: 'error', httpStatus: 503 });
    expect(runs.at(-1)?.error).toContain('503');
  });

  it('empty feed for a 20-job source closes nothing on the first run', async () => {
    const source = await newSource();
    ats.answer = manyJobs(20);
    await sync(source);

    ats.answer = [];
    const first = await sync(source);
    expect(first).toMatchObject({ status: 'error', closed: 0 });
    expect(first.error).toMatch(/empty feed/i);
    expect((await jobsOf(source)).every((r) => r.closedAt === null)).toBe(true);
    expect((await reload(source)).emptyRuns).toBe(1);

    // Two empty runs in a row: now they really are gone.
    const second = await sync(source);
    expect(second).toMatchObject({ status: 'ok', closed: 20 });
    expect((await jobsOf(source)).every((r) => r.closedAt !== null)).toBe(true);
    expect((await reload(source)).emptyRuns).toBe(0);
  });

  it('closed job reappearing reopens', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);
    ats.answer = [rawJob('a')];
    await sync(source);
    const closed = (await jobsOf(source)).find((r) => r.sourceJobId === 'b');
    expect(closed?.closedAt).not.toBeNull();

    ats.answer = [rawJob('a'), rawJob('b')];
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ added: 0, changed: 1, closed: 0 });
    const rows = await jobsOf(source);
    expect(rows).toHaveLength(2); // reopened, not duplicated
    const reopened = rows.find((r) => r.sourceJobId === 'b');
    expect(reopened?.id).toBe(closed?.id);
    expect(reopened?.closedAt).toBeNull();
  });
});

describe('sync: safety rules', () => {
  it('an unrecognised feed shape is an error and closes nothing', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);

    ats.answer = new FeedShapeError('fakeats', 'jobs: expected array');
    const outcome = await sync(source);
    expect(outcome.status).toBe('error');
    expect((await jobsOf(source))[0]?.closedAt).toBeNull();
  });

  it('an empty feed interrupted by a good run does not count as two in a row', async () => {
    const source = await newSource();
    const twenty = manyJobs(20);
    ats.answer = twenty;
    await sync(source);
    ats.answer = [];
    await sync(source);
    ats.answer = twenty;
    await sync(source);
    ats.answer = [];
    const outcome = await sync(source);
    expect(outcome).toMatchObject({ status: 'error', closed: 0 });
  });

  it('a small source that goes empty closes straight away', async () => {
    const source = await newSource();
    ats.answer = manyJobs(3);
    await sync(source);
    ats.answer = [];
    expect(await sync(source)).toMatchObject({ status: 'ok', closed: 3 });
  });

  it('three failures in a row set status failing and fetch daily; a success recovers', async () => {
    const source = await newSource();
    ats.answer = new Error('connection reset');
    await sync(source);
    await sync(source);
    let row = await reload(source);
    expect(row).toMatchObject({ status: 'active', consecutiveFailures: 2 });
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(6 * HOUR);

    await sync(source);
    row = await reload(source);
    expect(row).toMatchObject({ status: 'failing', consecutiveFailures: 3 });
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(DAY);

    ats.answer = [rawJob('a')];
    await sync(source);
    expect(await reload(source)).toMatchObject({ status: 'active', consecutiveFailures: 0 });
  });

  it('404 closes nothing; fourteen days of 404 set dead and queue re-detection', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);

    ats.answer = null;
    const first = await sync(source);
    expect(first).toMatchObject({ status: 'not_found', httpStatus: 404, closed: 0 });
    expect((await jobsOf(source))[0]?.closedAt).toBeNull();
    expect((await reload(source)).first404At?.getTime()).toBe(clock.getTime());

    clock = new Date(clock.getTime() + 13 * DAY);
    await sync(source);
    expect((await reload(source)).status).not.toBe('dead');

    clock = new Date(clock.getTime() + 1 * DAY);
    await sync(source);
    const dead = await reload(source);
    expect(dead.status).toBe('dead');
    expect(dead.deadReason).toMatch(/404/);
    const [company] = await t.db.select().from(companies).where(eq(companies.id, companyId));
    expect(company?.redetectAt?.getTime()).toBe(clock.getTime());
    expect((await jobsOf(source))[0]?.closedAt).toBeNull();
  });

  it('a 404 streak is reset by a successful fetch', async () => {
    const source = await newSource();
    ats.answer = null;
    await sync(source);
    ats.answer = [rawJob('a')];
    await sync(source);
    expect((await reload(source)).first404At).toBeNull();
  });

  it('adaptive schedule: 6 hours after a change, 24 hours once quiet for three days', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);
    let row = await reload(source);
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(6 * HOUR);

    clock = new Date(clock.getTime() + 2 * DAY);
    await sync(source); // unchanged, but the last change is still within three days
    row = await reload(source);
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(6 * HOUR);

    clock = new Date(clock.getTime() + 2 * DAY);
    await sync(source); // unchanged for four days now
    row = await reload(source);
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(DAY);
  });

  it('every run writes a fetch_runs row', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);
    ats.answer = new Error('boom');
    await sync(source);
    ats.answer = null;
    await sync(source);
    expect((await runsOf(source)).map((r) => r.status)).toEqual(['ok', 'error', 'not_found']);
  });

  it('a duplicate id inside one feed is stored once', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('a', { title: 'Copy' })];
    expect(await sync(source)).toMatchObject({ status: 'ok', added: 1 });
  });

  it('an opted-out company is no longer fetched and its jobs close', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);
    await t.db.update(companies).set({ optOut: true }).where(eq(companies.id, companyId));
    const fetchesBefore = ats.fetches;
    await sync(source);
    expect(ats.fetches).toBe(fetchesBefore);
    expect((await jobsOf(source))[0]?.closedAt).not.toBeNull();
    expect((await reload(source)).status).toBe('dead');
  });
});

describe('sync: locations, contacts, boards and dedupe', () => {
  it('geocodes a known city into job_locations with a point', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('r', { locationText: 'Remote' })];
    await sync(source);
    const rows = await t.db.execute<{ sourceJobId: string; city: string; hasPoint: boolean }>(sql`
      select j.source_job_id as "sourceJobId", l.city as "city", l.point is not null as "hasPoint"
      from job_locations l join jobs j on j.id = l.job_id
      where j.source_id = ${source.id}`);
    // The remote job has no location row at all.
    expect([...rows]).toEqual([{ sourceJobId: 'a', city: 'Bengaluru', hasPoint: true }]);
  });

  it('keeps emails from a posting in the private contacts table', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a', { descriptionHtml: '<p>Questions? Write to Jobs@Acme.example</p>' })];
    await sync(source);
    const rows = await t.db.select().from(contacts).where(eq(contacts.companyId, companyId));
    expect(rows).toMatchObject([{ email: 'jobs@acme.example', source: 'posting', verified: true }]);
  });

  it('board jobs find or create their company and carry the attribution', async () => {
    const source = await newSource(); // the company with domain acmeN.com
    const [boardSource] = await t.db
      .insert(sources)
      .values({ kind: 'board', provider: 'fakeboard', url: `https://board.example/${n}` })
      .returning();
    if (!boardSource) throw new Error('no board source');

    board.answer = [
      rawJob('k1', {
        company: { name: 'Completely New Co', website: 'https://www.newco.example/about' },
      }),
      rawJob('k2', {
        company: { name: 'Other Spelling', website: `https://acme${n}.com/careers` },
      }),
      rawJob('k3', { company: { name: `acme ${n}`, website: 'https://remoteok.com/c/acme' } }),
      rawJob('k4', { company: null }),
    ];
    const outcome = await syncSource(deps, boardSource);
    expect(outcome).toMatchObject({ status: 'ok', found: 4, added: 3 });

    const rows = await t.db
      .select()
      .from(jobs)
      .where(eq(jobs.sourceId, boardSource.id))
      .orderBy(jobs.sourceJobId);
    expect(rows.every((r) => r.attribution === 'Fake Board')).toBe(true);
    // Matched by domain, then by name; the board's own domain is never a company domain.
    expect(rows[1]?.companyId).toBe(source.companyId);
    expect(rows[2]?.companyId).toBe(source.companyId);
    const [created] = await t.db
      .select()
      .from(companies)
      .where(eq(companies.id, rows[0]?.companyId ?? 0));
    expect(created).toMatchObject({
      name: 'Completely New Co',
      slug: 'completely-new-co',
      domain: 'newco.example',
    });
  });

  it('shows one row for the same job seen through the ATS and a board', async () => {
    const source = await newSource();
    const [boardSource] = await t.db
      .insert(sources)
      .values({ kind: 'board', provider: 'fakeboard', url: `https://board.example/${n}` })
      .returning();
    if (!boardSource) throw new Error('no board source');
    const viaBoard = rawJob('b-77', {
      title: 'Staff Engineer',
      company: { name: 'whatever', website: `https://acme${n}.com` },
    });

    // The board sees it first, so for now the board row is the one shown.
    board.answer = [viaBoard];
    await syncSource(deps, boardSource);
    let [boardJob] = await t.db.select().from(jobs).where(eq(jobs.sourceId, boardSource.id));
    expect(boardJob?.canonicalJobId).toBeNull();

    // Then the company's own ATS lists it: that row becomes canonical, the board row hides.
    ats.answer = [rawJob('ats-1', { title: 'Staff Engineer' })];
    await sync(source);
    const [atsJob] = await jobsOf(source);
    [boardJob] = await t.db.select().from(jobs).where(eq(jobs.sourceId, boardSource.id));
    expect(atsJob?.canonicalJobId).toBeNull();
    expect(boardJob?.canonicalJobId).toBe(atsJob?.id);
    expect(boardJob?.dedupeKey).toBe(atsJob?.dedupeKey);

    // The ATS posting closes while the board still lists it: the board row is shown again.
    ats.answer = [];
    await sync(source);
    [boardJob] = await t.db.select().from(jobs).where(eq(jobs.sourceId, boardSource.id));
    expect(boardJob?.canonicalJobId).toBeNull();
    expect(boardJob?.closedAt).toBeNull();
  });
});

describe('runSync', () => {
  it('picks only sources that are due and not dead', async () => {
    await t.db.update(sources).set({ nextFetchAt: new Date('2030-01-01T00:00:00Z') });
    const due = await newSource();
    const later = await newSource();
    const dead = await newSource();
    await t.db
      .update(sources)
      .set({ nextFetchAt: new Date(clock.getTime() - HOUR) })
      .where(eq(sources.id, due.id));
    await t.db
      .update(sources)
      .set({ nextFetchAt: new Date(clock.getTime() + HOUR) })
      .where(eq(sources.id, later.id));
    await t.db
      .update(sources)
      .set({ nextFetchAt: new Date(clock.getTime() - HOUR), status: 'dead' })
      .where(eq(sources.id, dead.id));

    ats.answer = [rawJob('a')];
    const summary = await runSync(deps);
    expect(summary).toMatchObject({ sources: 1, ok: 1, added: 1 });
    expect(summary.outcomes[0]?.sourceId).toBe(due.id);
  });
});

describe('sync: custom careers pages', () => {
  it('a 304 keeps every open job open and counts as a success', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a'), rawJob('b')];
    await sync(source);

    clock = new Date(clock.getTime() + 6 * HOUR);
    ats.answer = new SourceNotModified('https://acme.example/careers');
    const outcome = await sync(source);

    expect(outcome).toMatchObject({ status: 'ok', httpStatus: 304, closed: 0 });
    const rows = await jobsOf(source);
    expect(rows.every((r) => r.closedAt === null)).toBe(true);
    expect(rows.every((r) => r.lastSeenAt.getTime() === clock.getTime())).toBe(true);
    expect((await reload(source)).consecutiveFailures).toBe(0);
  });

  it('a page that never produced jobs is marked dead with the reason', async () => {
    const source = await newSource();
    ats.answer = new CustomGiveUpError('https://acme.example/careers', 'no job data on the page');
    const outcome = await sync(source);

    expect(outcome.status).toBe('error');
    const row = await reload(source);
    expect(row.status).toBe('dead');
    expect(row.deadReason).toContain('no job data on the page');
  });

  it('a page that worked before is not killed by one empty day', async () => {
    const source = await newSource();
    ats.answer = [rawJob('a')];
    await sync(source);

    ats.answer = new CustomGiveUpError('https://acme.example/careers', 'no job data on the page');
    await sync(source);

    const row = await reload(source);
    expect(row).toMatchObject({ status: 'active', consecutiveFailures: 1 });
    expect((await jobsOf(source))[0]?.closedAt).toBeNull();
  });

  it('a 403 or 429 from the site waits a day before the next try', async () => {
    const source = await newSource();
    ats.answer = new CrawlStopError(429, 'acme.example');
    await sync(source);

    const row = await reload(source);
    expect(row.consecutiveFailures).toBe(1);
    expect(row.nextFetchAt.getTime() - clock.getTime()).toBe(DAY);
  });
});

describe('sync: job boards are a window, not the full list', () => {
  it('a board job that scrolls out of the feed stays open until unseen for 30 days', async () => {
    n += 1;
    const [boardSource] = await t.db
      .insert(sources)
      .values({ kind: 'board', provider: 'fakeboard', url: `https://board.example/window-${n}` })
      .returning();
    if (!boardSource) throw new Error('no board source');
    const company = { name: `Window Co ${n}`, website: `https://window${n}.example` };

    board.answer = [rawJob('old', { company }), rawJob('new', { company })];
    await syncSource(deps, boardSource);

    // Newer jobs pushed 'old' out of the window: it is not filled, so it stays open.
    clock = new Date(clock.getTime() + 7 * DAY);
    board.answer = [rawJob('new', { company })];
    const week = await syncSource(deps, boardSource);
    expect(week.closed).toBe(0);

    clock = new Date(clock.getTime() + 24 * DAY);
    const month = await syncSource(deps, boardSource);
    expect(month.closed).toBe(1);
    const rows = await t.db.select().from(jobs).where(eq(jobs.sourceId, boardSource.id));
    expect(rows.find((r) => r.sourceJobId === 'old')?.closedAt).not.toBeNull();
    expect(rows.find((r) => r.sourceJobId === 'new')?.closedAt).toBeNull();
  });
});

describe('sync: force and company-name tags', () => {
  it('rewrites unchanged jobs when forced, and never tags a company with its own name', async () => {
    const source = await newSource();
    const named = async (raw: Parameters<typeof stubNormalize>[0]) => ({
      ...(await stubNormalize(raw)),
      techTags: ['Go', `acme ${n}`],
    });
    ats.answer = [rawJob('a')];
    await syncSource({ ...deps, normalize: named }, await reload(source));
    expect((await jobsOf(source))[0]?.techTags).toEqual(['Go']);

    const retagged = async (raw: Parameters<typeof stubNormalize>[0]) => ({
      ...(await stubNormalize(raw)),
      techTags: ['Rust'],
    });
    // Same content hash: a normal run leaves the row alone...
    await syncSource({ ...deps, normalize: retagged }, await reload(source));
    expect((await jobsOf(source))[0]?.techTags).toEqual(['Go']);
    // ...and a forced run applies the new rules.
    const forced = await syncSource(
      { ...deps, normalize: retagged, force: true },
      await reload(source),
    );
    expect(forced).toMatchObject({ added: 0, changed: 1, closed: 0 });
    expect((await jobsOf(source))[0]?.techTags).toEqual(['Rust']);
  });
});
