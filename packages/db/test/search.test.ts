import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  companies,
  countJobs,
  filtersToParams,
  getCity,
  jobs,
  parseJobFilters,
  searchJobs,
  seed,
  sources,
  suggestCities,
  type JobFilters,
  type NewJob,
} from '../src/index';
import { createTestDb, type TestDb } from '../src/testing';

let t: TestDb;
let acme: number;
let yc: number;
let atsSource: number;
let boardSource: number;
let seq = 0;

const BENGALURU = 1277333;
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

async function addJob(overrides: Partial<NewJob> & { title: string }, city?: number) {
  seq += 1;
  const [row] = await t.db
    .insert(jobs)
    .values({
      publicId: `p${seq}`,
      companyId: acme,
      sourceId: atsSource,
      sourceJobId: String(seq),
      descriptionHtml: '<p>Work with Go and PostgreSQL.</p>',
      descriptionText: 'Work with Go and PostgreSQL.',
      applyUrl: 'https://acme.example/jobs',
      contentHash: `h${seq}`,
      dedupeKey: `d${seq}`,
      remoteScope: 'onsite',
      postedAt: daysAgo(2),
      firstSeenAt: daysAgo(2),
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('no job');
  if (city) {
    await t.db.execute(sql`
      insert into job_locations (job_id, city, country, point)
      select ${row.id}, name, country, point from cities where id = ${city}`);
  }
  return row;
}

const titles = async (f: JobFilters) => (await searchJobs(t.db, f)).map((j) => j.title).sort();

beforeAll(async () => {
  t = await createTestDb();
  await seed(t.db);
  const [a] = await t.db
    .insert(companies)
    .values({ name: 'Acme', slug: 'acme', domain: 'acme.example' })
    .returning();
  const [y] = await t.db
    .insert(companies)
    .values({
      name: 'Kestrel Labs',
      slug: 'kestrel-labs',
      domain: 'kestrel.example',
      ycBatch: 'W24',
    })
    .returning();
  const [s] = await t.db
    .insert(sources)
    .values({ companyId: a?.id, kind: 'ats', provider: 'greenhouse', slug: 'acme' })
    .returning();
  const [b] = await t.db
    .insert(sources)
    .values({ kind: 'board', provider: 'remoteok', url: 'https://remoteok.com/api?search-test' })
    .returning();
  if (!a || !y || !s || !b) throw new Error('setup failed');
  acme = a.id;
  yc = y.id;
  atsSource = s.id;
  boardSource = b.id;

  const hyderabad = (await suggestCities(t.db, 'hyderabad'))[0]?.id;

  await addJob(
    {
      title: 'Backend Engineer, Payments',
      seniority: 'senior',
      countries: ['IN'],
      salaryMin: 2_800_000,
      salaryMax: 4_000_000,
      salaryCurrency: 'INR',
      salaryPeriod: 'year',
      techTags: ['Go', 'PostgreSQL'],
      minYears: 4,
      maxYears: 7,
      category: 'engineering',
    },
    BENGALURU,
  );
  await addJob(
    {
      title: 'Senior Backend Engineer',
      companyId: yc,
      remoteScope: 'worldwide',
      seniority: 'senior',
      salaryMin: 120_000,
      salaryMax: 160_000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      postedAt: new Date(Date.now() - 3_600_000),
      firstSeenAt: new Date(Date.now() - 3_600_000),
      visaSponsorship: true,
      category: 'engineering',
      techTags: ['Go'],
    },
    undefined,
  );
  await addJob(
    {
      title: 'Data Engineer Intern',
      seniority: 'intern',
      countries: ['IN'],
      remoteScope: 'hybrid',
      minYears: 0,
      maxYears: 1,
      category: 'data',
    },
    hyderabad,
  );
  await addJob({
    title: 'Remote Backend Engineer, US only',
    remoteScope: 'country',
    countries: ['US'],
    countryLimit: ['US'],
    category: 'engineering',
  });
  await addJob(
    {
      title: 'Old Platform Engineer',
      postedAt: daysAgo(90),
      firstSeenAt: daysAgo(90),
      countries: ['IN'],
      category: 'engineering',
    },
    BENGALURU,
  );
  await addJob({ title: 'Closed Backend Engineer', closedAt: new Date(), category: 'engineering' });
  const canonical = await addJob({ title: 'Board Copy Target', category: 'engineering' });
  await addJob({
    title: 'Board Copy',
    sourceId: boardSource,
    canonicalJobId: canonical.id,
    attribution: 'Remote OK',
    category: 'engineering',
  });
});

afterAll(async () => {
  await t.destroy();
});

describe('searchJobs', () => {
  it('lists open, canonical jobs only, newest first', async () => {
    const rows = await searchJobs(t.db, {});
    const all = rows.map((r) => r.title);
    expect(all).not.toContain('Closed Backend Engineer');
    expect(all).not.toContain('Board Copy');
    expect(all[0]).toBe('Senior Backend Engineer');
    expect(await countJobs(t.db, {})).toBe(rows.length);
    expect(rows[0]).toMatchObject({
      companyName: 'Kestrel Labs',
      companySlug: 'kestrel-labs',
      ycBatch: 'W24',
      provider: 'greenhouse',
    });
  });

  it('hides every job of a company that opted out', async () => {
    await t.db
      .update(companies)
      .set({ optOut: true })
      .where(sql`id = ${yc}`);
    expect(await titles({})).not.toContain('Senior Backend Engineer');
    await t.db
      .update(companies)
      .set({ optOut: false })
      .where(sql`id = ${yc}`);
  });

  it('keyword search uses the tsvector column', async () => {
    expect(await titles({ q: 'backend engineer' })).toEqual([
      'Backend Engineer, Payments',
      'Remote Backend Engineer, US only',
      'Senior Backend Engineer',
    ]);
    expect(await titles({ q: 'postgresql intern' })).toEqual(['Data Engineer Intern']);
  });

  it('date posted', async () => {
    expect(await titles({ posted: '24h' })).toEqual(['Senior Backend Engineer']);
    expect(await titles({ posted: 'week' })).not.toContain('Old Platform Engineer');
    expect(await titles({ fresh: true })).not.toContain('Old Platform Engineer');
  });

  it('experience level and years', async () => {
    expect(await titles({ level: 'internship' })).toEqual(['Data Engineer Intern']);
    expect(await titles({ level: 'mid-senior' })).toEqual([
      'Backend Engineer, Payments',
      'Senior Backend Engineer',
    ]);
    // 8+ years rules out the 4 to 7 and 0 to 1 ranges; jobs that state no years stay in.
    const eightPlus = await titles({ exp: '8+' });
    expect(eightPlus).not.toContain('Backend Engineer, Payments');
    expect(eightPlus).not.toContain('Data Engineer Intern');
    expect(eightPlus).toContain('Senior Backend Engineer');
    expect(await titles({ exp: '5-8' })).toContain('Backend Engineer, Payments');
  });

  it('remote, hybrid, on-site', async () => {
    expect(await titles({ remote: 'remote' })).toEqual([
      'Remote Backend Engineer, US only',
      'Senior Backend Engineer',
    ]);
    expect(await titles({ remote: 'hybrid' })).toEqual(['Data Engineer Intern']);
    expect(await titles({ remote: 'onsite' })).toContain('Backend Engineer, Payments');
  });

  it('city and distance use PostGIS; remote jobs ignore the distance filter', async () => {
    const near = await searchJobs(t.db, { city: BENGALURU, km: 25 });
    const names = near.map((r) => r.title);
    expect(names).toContain('Backend Engineer, Payments');
    expect(names).toContain('Senior Backend Engineer'); // remote: no point, still shown
    expect(names).not.toContain('Data Engineer Intern'); // Hyderabad is about 500 km away
    expect(near.find((r) => r.title === 'Backend Engineer, Payments')).toMatchObject({
      distanceKm: 0,
      city: 'Bengaluru',
    });
    expect(near.find((r) => r.title === 'Senior Backend Engineer')?.distanceKm).toBeNull();

    // On-site within 25 km of the city only.
    expect(await titles({ city: BENGALURU, km: 25, remote: 'onsite' })).toEqual([
      'Backend Engineer, Payments',
      'Old Platform Engineer',
    ]);
    // A city with no distance means "in this city".
    expect(await titles({ city: BENGALURU })).toEqual([
      'Backend Engineer, Payments',
      'Old Platform Engineer',
    ]);
    // The visitor's own position works the same way.
    expect(await titles({ near: { lat: 12.97, lon: 77.59 }, km: 10, remote: 'onsite' })).toEqual([
      'Backend Engineer, Payments',
      'Old Platform Engineer',
    ]);
  });

  it('minimum salary compares across currencies', async () => {
    // 20 lakh INR a year is about 24,000 USD: both salaried jobs pass.
    expect(await titles({ salaryMin: 2_000_000, currency: 'INR' })).toEqual([
      'Backend Engineer, Payments',
      'Senior Backend Engineer',
    ]);
    // 100k USD: only the USD job (40 lakh INR is about 48k USD).
    expect(await titles({ salaryMin: 100_000, currency: 'USD' })).toEqual([
      'Senior Backend Engineer',
    ]);
  });

  it('hires from a country: local jobs, plus remote jobs with no limit that excludes it', async () => {
    const india = await titles({ hiresFrom: 'IN' });
    expect(india).toContain('Backend Engineer, Payments');
    expect(india).toContain('Senior Backend Engineer'); // worldwide remote
    expect(india).not.toContain('Remote Backend Engineer, US only');
    expect(await titles({ hiresFrom: 'US' })).toContain('Remote Backend Engineer, US only');
  });

  it('company, YC, visa, source, category, skill and country', async () => {
    expect(await titles({ yc: true })).toEqual(['Senior Backend Engineer']);
    expect(await titles({ company: 'kestrel-labs' })).toEqual(['Senior Backend Engineer']);
    expect(await titles({ visa: true })).toEqual(['Senior Backend Engineer']);
    expect(await titles({ source: 'remoteok' })).toEqual([]);
    expect(await titles({ category: 'data' })).toEqual(['Data Engineer Intern']);
    expect(await titles({ skill: 'PostgreSQL' })).toEqual(['Backend Engineer, Payments']);
    expect(await titles({ country: 'US' })).toEqual(['Remote Backend Engineer, US only']);
  });

  it('pages through results', async () => {
    const total = await countJobs(t.db, {});
    const first = await searchJobs(t.db, {}, { limit: 2 });
    const second = await searchJobs(t.db, { page: 2 }, { limit: 2 });
    expect(first).toHaveLength(2);
    expect(second.length).toBe(Math.min(2, total - 2));
    expect(second[0]?.id).not.toBe(first[0]?.id);
    expect(second[0]?.id).not.toBe(first[1]?.id);
  });

  it('firstSeenAfter limits to new jobs (alerts)', async () => {
    const rows = await searchJobs(t.db, {}, { firstSeenAfter: daysAgo(1) });
    expect(rows.map((r) => r.title)).toEqual(['Senior Backend Engineer']);
  });
});

describe('parseJobFilters', () => {
  it('round-trips through URL parameters', () => {
    const filters: JobFilters = {
      q: 'backend engineer',
      posted: 'week',
      level: 'mid-senior',
      exp: '3-5',
      remote: 'hybrid',
      city: BENGALURU,
      km: 25,
      salaryMin: 2000000,
      currency: 'INR',
      hiresFrom: 'IN',
      category: 'engineering',
      company: 'kestrel-labs',
      source: 'ashby',
      skill: 'Go',
      yc: true,
      visa: true,
      fresh: true,
      page: 3,
    };
    const params = filtersToParams(filters);
    expect(parseJobFilters(new URLSearchParams(params))).toEqual(filters);
    expect(parseJobFilters(params)).toEqual(filters);
  });

  it('drops values it does not recognise instead of throwing', () => {
    expect(
      parseJobFilters({
        posted: 'yesterday',
        level: 'wizard',
        km: '33',
        city: 'bengaluru',
        salary_min: '-5',
        cur: 'rupees',
        hires_from: 'India',
        near: '999,999',
        page: '0',
        company: "x'; drop table jobs;--",
        q: '   ',
      }),
    ).toEqual({});
  });

  it('accepts a Next.js-style searchParams object with array values', () => {
    expect(parseJobFilters({ q: ['go', 'rust'], yc: '1', near: '12.97,77.59' })).toEqual({
      q: 'go',
      yc: true,
      near: { lat: 12.97, lon: 77.59 },
    });
  });
});

describe('cities', () => {
  it('suggests by prefix and by alternate name, biggest first', async () => {
    const byName = await suggestCities(t.db, 'beng');
    expect(byName[0]).toMatchObject({ id: BENGALURU, name: 'Bengaluru', country: 'IN' });
    expect((await suggestCities(t.db, 'bangal'))[0]?.id).toBe(BENGALURU);
    expect(await suggestCities(t.db, 'b')).toEqual([]);
    expect(await suggestCities(t.db, '%')).toEqual([]);
  });

  it('looks a city up by id', async () => {
    expect(await getCity(t.db, BENGALURU)).toMatchObject({ name: 'Bengaluru' });
    expect(await getCity(t.db, 1)).toBeNull();
  });
});
