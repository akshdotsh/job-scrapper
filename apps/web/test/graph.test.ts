import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countJobs, type JobFilters } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  GRAPH_PAGE,
  GraphRequestError,
  companyNodeId,
  getGraphLevel,
  getGraphRoot,
  groupNodeId,
  parseGraphGroup,
  parseNodeId,
  type GraphLevel,
} from '../src/lib/queries/graph';
import {
  BENGALURU,
  addCity,
  addCompany,
  addJob,
  addSource,
  daysAgo,
  northOfBengaluru,
} from './helpers';

let t: TestDb;

const sum = (level: GraphLevel) => level.children.reduce((n, c) => n + (c.count ?? 0), 0);
const near: JobFilters = { near: { lat: BENGALURU.lat, lon: BENGALURU.lon } };

beforeAll(async () => {
  t = await createTestDb();
  const { db } = t;
  await addCity(db, BENGALURU);

  // Twelve small companies: one Go job each, 4 km from the centre, no salary.
  for (let i = 1; i <= 12; i += 1) {
    const n = String(i).padStart(2, '0');
    const companyId = await addCompany(db, { name: `Small ${n}`, slug: `small-${n}` });
    const sourceId = await addSource(db, { companyId, slug: `small-${n}` });
    await addJob(db, {
      companyId,
      sourceId,
      title: `Backend Engineer ${n}`,
      techTags: ['Go'],
      remoteScope: 'hybrid',
      countries: ['IN'],
      location: northOfBengaluru(4),
    });
  }

  // Kestrel: three jobs that differ in skill, salary and distance.
  const kestrel = await addCompany(db, {
    name: 'Kestrel Labs',
    slug: 'kestrel-labs',
    ycBatch: 'W24',
  });
  const kestrelSource = await addSource(db, {
    companyId: kestrel,
    provider: 'ashby',
    slug: 'kestrel',
  });
  await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Senior Backend Engineer',
    techTags: ['Go', 'PostgreSQL'],
    remoteScope: 'hybrid',
    countries: ['IN'],
    salaryMin: 2_800_000,
    salaryMax: 3_000_000,
    salaryCurrency: 'INR',
    salaryPeriod: 'year',
    location: northOfBengaluru(16),
  });
  await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Data Engineer',
    techTags: ['Python'],
    remoteScope: 'worldwide',
    salaryMin: 120_000,
    salaryMax: 150_000,
    salaryCurrency: 'USD',
    salaryPeriod: 'year',
  });
  await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Office Manager',
    techTags: [],
    category: 'operations',
    remoteScope: 'onsite',
  });
  // Not in any tree: a closed job, and a hidden duplicate.
  const closed = await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Closed Role',
    techTags: ['Go'],
    closedAt: daysAgo(2),
  });
  await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Duplicate Role',
    techTags: ['Go'],
    canonicalJobId: closed.id,
  });

  // Bigco: eleven Rust jobs, to page through the jobs of one company.
  const bigco = await addCompany(db, { name: 'Bigco', slug: 'bigco' });
  const bigcoSource = await addSource(db, { companyId: bigco, provider: 'lever', slug: 'bigco' });
  for (let i = 1; i <= 11; i += 1) {
    await addJob(db, {
      companyId: bigco,
      sourceId: bigcoSource,
      title: `Rust Engineer ${i}`,
      techTags: ['Rust'],
      remoteScope: 'onsite',
    });
  }

  // A company that asked to be removed never shows up.
  const gone = await addCompany(db, { name: 'Opted Out', slug: 'opted-out', optOut: true });
  const goneSource = await addSource(db, { companyId: gone, slug: 'opted-out' });
  await addJob(db, { companyId: gone, sourceId: goneSource, title: 'Hidden', techTags: ['Go'] });
});

afterAll(async () => {
  await t.destroy();
});

describe('node ids', () => {
  it('round-trips group and company ids', () => {
    expect(parseNodeId(null)).toEqual({ kind: 'root' });
    expect(parseNodeId('root')).toEqual({ kind: 'root' });
    expect(parseNodeId(groupNodeId('skill', 'C++'))).toEqual({
      kind: 'group',
      ref: { group: 'skill', key: 'C++' },
    });
    expect(parseNodeId(companyNodeId('kestrel-labs', groupNodeId('skill', 'a@b:c')))).toEqual({
      kind: 'company',
      slug: 'kestrel-labs',
      ref: { group: 'skill', key: 'a@b:c' },
    });
    expect(parseNodeId('c:kestrel-labs')).toEqual({
      kind: 'company',
      slug: 'kestrel-labs',
      ref: null,
    });
  });

  it('rejects ids it did not make', () => {
    expect(parseNodeId('x:what')).toBeNull();
    expect(parseNodeId('c:Not A Slug')).toBeNull();
    expect(parseNodeId('g:company:acme')).toBeNull();
    expect(parseGraphGroup('nonsense')).toBe('skill');
    expect(parseGraphGroup('salary')).toBe('salary');
  });
});

describe('getGraphLevel', () => {
  it('has 26 open jobs to work with', async () => {
    expect(await countJobs(t.db, {})).toBe(26);
    const root = await getGraphRoot(t.db, { q: 'engineer' }, 'Bengaluru');
    expect(root).toMatchObject({ id: 'root', label: 'Engineer', sub: 'Bengaluru' });
  });

  it('groups by skill, with a bucket for jobs that list none', async () => {
    const level = await getGraphLevel(t.db, {}, { group: 'skill' });
    const byLabel = Object.fromEntries(level.children.map((c) => [c.label, c.count]));
    expect(byLabel).toEqual({
      Go: 13,
      Rust: 11,
      PostgreSQL: 1,
      Python: 1,
      'No skills listed': 1,
    });
    expect(level.children[0]).toMatchObject({ id: 'g:skill:Go', kind: 'skill', sub: '13 jobs' });
    // 26 jobs, one of which carries two skills.
    expect(sum(level)).toBe(27);
    expect(level.more).toBeNull();
  });

  it('caps a branch at ten children plus a more node, and the pages add up', async () => {
    const parent = groupNodeId('skill', 'Go');
    const first = await getGraphLevel(t.db, {}, { group: 'skill', parent });
    expect(first.children).toHaveLength(GRAPH_PAGE);
    expect(first.total).toBe(13);
    expect(first.more).toMatchObject({
      kind: 'more',
      offset: 10,
      count: 3,
      label: 'Show 3 more companies',
    });
    expect(first.children.every((c) => c.kind === 'company' && c.id.endsWith(`@${parent}`))).toBe(
      true,
    );

    const second = await getGraphLevel(t.db, {}, { group: 'skill', parent, offset: 10 });
    expect(second.children).toHaveLength(3);
    expect(second.more).toBeNull();
    // Companies under "Go" hold exactly the jobs the Go node counted.
    expect(sum(first) + sum(second)).toBe(13);
    const ids = [...first.children, ...second.children].map((c) => c.id);
    expect(new Set(ids).size).toBe(13);
  });

  it('groups by company: search -> companies -> jobs', async () => {
    const first = await getGraphLevel(t.db, {}, { group: 'company' });
    expect(first.total).toBe(14);
    expect(first.children).toHaveLength(10);
    expect(first.children[0]).toMatchObject({
      id: 'c:bigco',
      label: 'Bigco',
      count: 11,
      sub: '11 roles',
    });
    expect(first.children[1]).toMatchObject({ id: 'c:kestrel-labs', count: 3 });
    expect(first.more?.count).toBe(4);
    const second = await getGraphLevel(t.db, {}, { group: 'company', offset: 10 });
    expect(sum(first) + sum(second)).toBe(26);
    expect(first.children.some((c) => c.label === 'Opted Out')).toBe(false);

    const jobs = await getGraphLevel(t.db, {}, { group: 'company', parent: 'c:kestrel-labs' });
    expect(jobs.children.map((c) => c.label).sort()).toEqual([
      'Data Engineer',
      'Office Manager',
      'Senior Backend Engineer',
    ]);
    const senior = jobs.children.find((c) => c.label === 'Senior Backend Engineer');
    expect(senior).toMatchObject({ kind: 'job', sub: '₹28 to 30 LPA, hybrid' });
    expect(senior?.href).toBe(`/job/kestrel-labs/senior-backend-engineer-${senior?.publicId}`);
  });

  it('pages through the jobs of one company', async () => {
    const first = await getGraphLevel(t.db, {}, { group: 'company', parent: 'c:bigco' });
    expect(first.children).toHaveLength(10);
    expect(first.more).toMatchObject({ offset: 10, label: 'Show 1 more job' });
    const second = await getGraphLevel(
      t.db,
      {},
      { group: 'company', parent: 'c:bigco', offset: 10 },
    );
    expect(second.children).toHaveLength(1);
    expect(second.more).toBeNull();
  });

  it('narrows a company to the group it sits under', async () => {
    const parent = companyNodeId('kestrel-labs', groupNodeId('skill', 'Go'));
    const jobs = await getGraphLevel(t.db, {}, { group: 'skill', parent });
    expect(jobs.children.map((c) => c.label)).toEqual(['Senior Backend Engineer']);
    expect(jobs.children[0]?.id).toBe(`j:${jobs.children[0]?.publicId}@${parent}`);

    const none = companyNodeId('kestrel-labs', groupNodeId('skill', ''));
    const unlisted = await getGraphLevel(t.db, {}, { group: 'skill', parent: none });
    expect(unlisted.children.map((c) => c.label)).toEqual(['Office Manager']);
  });

  it('groups by salary band in INR, and the bands add up to the search', async () => {
    const level = await getGraphLevel(t.db, {}, { group: 'salary' });
    expect(level.children.map((c) => [c.label, c.count])).toEqual([
      ['₹20 to 40 LPA', 1],
      ['₹70 LPA and up', 1],
      ['Salary not listed', 24],
    ]);
    expect(sum(level)).toBe(26);

    const band = level.children[0]!;
    const companies = await getGraphLevel(t.db, {}, { group: 'salary', parent: band.id });
    expect(companies.children).toHaveLength(1);
    expect(companies.children[0]).toMatchObject({ label: 'Kestrel Labs', count: 1 });
    const jobs = await getGraphLevel(
      t.db,
      {},
      { group: 'salary', parent: companies.children[0]!.id },
    );
    expect(jobs.children.map((c) => c.label)).toEqual(['Senior Backend Engineer']);
  });

  it('uses round thousands when another currency is chosen', async () => {
    const level = await getGraphLevel(t.db, { currency: 'USD' }, { group: 'salary' });
    const labels = level.children.map((c) => c.label);
    // 30 lakh INR is about $36k; $150k sits on the upper bound of its band.
    expect(labels).toEqual(['Under $50k', '$150k to $200k', 'Salary not listed']);
  });

  it('groups by distance rings from a position, and the rings add up', async () => {
    const level = await getGraphLevel(t.db, near, { group: 'distance' });
    expect(level.children.map((c) => [c.label, c.count])).toEqual([
      ['Within 10 km', 12],
      ['10 to 25 km', 1],
      ['Remote, no office', 1],
      ['Location not given', 12],
    ]);
    expect(sum(level)).toBe(26);

    const ring = await getGraphLevel(t.db, near, { group: 'distance', parent: 'g:distance:25' });
    expect(ring.children).toHaveLength(1);
    expect(ring.children[0]).toMatchObject({ label: 'Kestrel Labs', sub: '1 role, 16 km away' });
  });

  it('measures from the chosen city when there is one', async () => {
    const filters: JobFilters = { city: BENGALURU.id, km: 10 };
    const level = await getGraphLevel(t.db, filters, { group: 'distance' });
    // Within 10 km of the city, plus remote jobs, which ignore the distance filter.
    expect(level.children.map((c) => [c.label, c.count])).toEqual([
      ['Within 10 km', 12],
      ['Remote, no office', 1],
    ]);
    expect(sum(level)).toBe(await countJobs(t.db, filters));
  });

  it('refuses distance grouping without a city or a position', async () => {
    await expect(getGraphLevel(t.db, {}, { group: 'distance' })).rejects.toMatchObject({
      name: 'GraphRequestError',
      code: 'origin_required',
    });
    await expect(
      getGraphLevel(t.db, {}, { group: 'skill', parent: 'g:distance:10' }),
    ).rejects.toBeInstanceOf(GraphRequestError);
  });

  it('rejects unknown parents and unknown buckets', async () => {
    await expect(
      getGraphLevel(t.db, {}, { group: 'skill', parent: 'bogus' }),
    ).rejects.toMatchObject({
      code: 'bad_parent',
    });
    await expect(
      getGraphLevel(t.db, {}, { group: 'salary', parent: 'g:salary:b99' }),
    ).rejects.toMatchObject({ code: 'bad_parent' });
  });

  it('respects the search filters at every level', async () => {
    const remote: JobFilters = { remote: 'remote' };
    const skills = await getGraphLevel(t.db, remote, { group: 'skill' });
    expect(skills.children.map((c) => [c.label, c.count])).toEqual([['Python', 1]]);

    const yc = await getGraphLevel(t.db, { yc: true }, { group: 'company' });
    expect(yc.children.map((c) => c.label)).toEqual(['Kestrel Labs']);

    const q = await getGraphLevel(t.db, { q: 'rust' }, { group: 'company' });
    expect(q.children.map((c) => [c.label, c.count])).toEqual([['Bigco', 11]]);

    // A skill filter leaves only the companies and jobs that have it.
    const go: JobFilters = { skill: 'Go' };
    const companies = await getGraphLevel(t.db, go, { group: 'company' });
    expect(companies.total).toBe(13);
    expect(sum(companies)).toBe(10);
    const jobs = await getGraphLevel(t.db, go, { group: 'company', parent: 'c:kestrel-labs' });
    expect(jobs.children.map((c) => c.label)).toEqual(['Senior Backend Engineer']);
    expect(await countJobs(t.db, go)).toBe(13);
  });
});
