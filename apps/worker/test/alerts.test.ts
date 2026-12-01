import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertsSent, companies, jobs, savedSearches, sources } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { checkOpenJobsDrop, runAlerts, type Mailer, type OutgoingEmail } from '../src/alerts';
import { parseGeoNamesDump } from '../src/geo-import';

let t: TestDb;
let sourceId: number;
let companyId: number;
let seq = 0;
const sent: OutgoingEmail[] = [];
const mailer: Mailer = {
  async send(email) {
    sent.push(email);
  },
};

beforeAll(async () => {
  t = await createTestDb();
  const [company] = await t.db
    .insert(companies)
    .values({ name: 'Kestrel Labs', slug: 'kestrel-labs', domain: 'kestrel.example' })
    .returning();
  const [source] = await t.db
    .insert(sources)
    .values({ companyId: company?.id, kind: 'ats', provider: 'ashby', slug: 'kestrel' })
    .returning();
  if (!company || !source) throw new Error('setup failed');
  companyId = company.id;
  sourceId = source.id;
});
afterAll(async () => {
  await t.destroy();
});

async function addJob(title: string, firstSeenAt: Date, closedAt: Date | null = null) {
  seq += 1;
  const [row] = await t.db
    .insert(jobs)
    .values({
      publicId: `pub${seq}`,
      companyId,
      sourceId,
      sourceJobId: String(seq),
      title,
      descriptionHtml: '<p>Work on the platform.</p>',
      descriptionText: 'Work on the platform.',
      applyUrl: 'https://kestrel.example/jobs',
      contentHash: `h${seq}`,
      dedupeKey: `d${seq}`,
      firstSeenAt,
      closedAt,
    })
    .returning();
  if (!row) throw new Error('no job');
  return row;
}

describe('runAlerts', () => {
  const created = new Date('2026-12-01T00:00:00Z');

  it('emails only new jobs that match, once, and never twice for the same job', async () => {
    await t.db
      .insert(savedSearches)
      .values({ name: 'Backend roles', query: { q: 'backend' }, createdAt: created });
    await addJob('Old Backend Engineer', new Date('2026-11-20T00:00:00Z')); // before the search existed
    const fresh = await addJob('Senior Backend Engineer', new Date('2026-12-01T05:00:00Z'));
    await addJob('Product Designer', new Date('2026-12-01T05:00:00Z')); // does not match

    const now = new Date('2026-12-01T06:00:00Z');
    const first = await runAlerts(t.db, mailer, {
      to: 'me@example.com',
      siteUrl: 'https://jobs.example',
      now,
    });
    expect(first).toMatchObject({ searches: 1, matches: 1, emailed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe('1 new job matches your alerts');
    expect(sent[0]?.text).toContain('Senior Backend Engineer, Kestrel Labs');
    expect(sent[0]?.text).toContain(
      `https://jobs.example/job/kestrel-labs/senior-backend-engineer-${fresh.publicId}`,
    );
    expect(sent[0]?.text).not.toContain('Old Backend Engineer');
    expect(await t.db.select().from(alertsSent)).toHaveLength(1);

    const later = new Date('2026-12-01T09:00:00Z');
    const second = await runAlerts(t.db, mailer, { to: 'me@example.com', now: later });
    expect(second).toMatchObject({ emailed: false, reason: 'No new matching jobs' });
    expect(sent).toHaveLength(1);
  });

  it('sends at most one email per hour', async () => {
    await addJob('Backend Engineer, Payments', new Date('2026-12-01T09:10:00Z'));
    const soon = new Date('2026-12-01T06:30:00Z'); // 30 minutes after the last email
    const result = await runAlerts(t.db, mailer, { to: 'me@example.com', now: soon });
    expect(result.emailed).toBe(false);
    expect(result.reason).toMatch(/last hour/);

    const later = new Date('2026-12-01T10:00:00Z');
    expect((await runAlerts(t.db, mailer, { to: 'me@example.com', now: later })).emailed).toBe(
      true,
    );
    expect(sent).toHaveLength(2);
  });

  it('records nothing when there is no mailer, so the jobs are retried', async () => {
    await addJob('Staff Backend Engineer', new Date('2026-12-01T10:30:00Z'));
    const now = new Date('2026-12-01T12:00:00Z');
    const before = (await t.db.select().from(alertsSent)).length;
    const result = await runAlerts(t.db, null, { to: 'me@example.com', now });
    expect(result).toMatchObject({
      emailed: false,
      matches: 1,
      reason: 'RESEND_API_KEY is not set',
    });
    expect(await t.db.select().from(alertsSent)).toHaveLength(before);
  });
});

describe('checkOpenJobsDrop', () => {
  it('raises the alarm when open jobs fall more than 10% in a day', async () => {
    const db2 = await createTestDb();
    try {
      const [company] = await db2.db.insert(companies).values({ name: 'A', slug: 'a' }).returning();
      const [source] = await db2.db
        .insert(sources)
        .values({ companyId: company?.id, kind: 'ats', provider: 'x', slug: 'a' })
        .returning();
      if (!company || !source) throw new Error('setup failed');
      const now = new Date('2026-12-02T00:00:00Z');
      const old = new Date('2026-11-25T00:00:00Z');
      const justNow = new Date('2026-12-01T20:00:00Z');
      const rows = Array.from({ length: 10 }, (_, i) => ({
        publicId: `p${i}`,
        companyId: company.id,
        sourceId: source.id,
        sourceJobId: String(i),
        title: `Job ${i}`,
        descriptionHtml: '',
        descriptionText: '',
        applyUrl: 'https://a.example',
        contentHash: 'h',
        dedupeKey: `d${i}`,
        firstSeenAt: old,
        closedAt: i < 1 ? justNow : null, // 1 of 10 closed today: exactly 10%, not more
      }));
      await db2.db.insert(jobs).values(rows);
      expect(await checkOpenJobsDrop(db2.db, now)).toMatchObject({
        openNow: 9,
        openDayAgo: 10,
        alarm: false,
      });

      await db2.db.update(jobs).set({ closedAt: justNow }).where(eq(jobs.sourceJobId, '1'));
      const check = await checkOpenJobsDrop(db2.db, now);
      expect(check).toMatchObject({ openNow: 8, openDayAgo: 10, alarm: true });
      expect(check.drop).toBeCloseTo(0.2);
    } finally {
      await db2.destroy();
    }
  });
});

describe('parseGeoNamesDump', () => {
  it('reads GeoNames tab-separated lines', () => {
    const line = [
      '1277333',
      'Bengaluru',
      'Bengaluru',
      'Bangalore,Bengaluru',
      '12.97194',
      '77.59369',
      'P',
      'PPLA',
      'IN',
      '',
      '19',
      '',
      '',
      '',
      '8495492',
      '',
      '920',
      'Asia/Kolkata',
      '2025-01-01',
    ].join('\t');
    expect(parseGeoNamesDump(`${line}\n\nnot a row\n`)).toEqual([
      {
        id: 1277333,
        name: 'Bengaluru',
        asciiName: 'Bengaluru',
        altNames: ['Bangalore', 'Bengaluru'],
        country: 'IN',
        admin1: '19',
        population: 8495492,
        lat: 12.97194,
        lon: 77.59369,
      },
    ]);
  });
});
