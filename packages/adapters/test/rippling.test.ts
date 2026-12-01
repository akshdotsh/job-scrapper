// Fixtures: real responses from Rippling's own board. The list is trimmed to four rows (three
// locations of one job, one row of another); the two job details are whole.
import { describe, expect, it } from 'vitest';
import {
  createRipplingAdapter,
  DetailCapError,
  FeedShapeError,
  IncompleteFeedError,
} from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const LIST = 'https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs';
const MULTI = '96601a74-e7b6-469d-8c69-6fdfd1c83bc0';
const SINGLE = '03f06c72-3459-477f-85f6-558e15a7c992';
const fast = { detailDelayMs: 0 };
const ref = { slug: 'rippling', url: null };

const list: FakeRoute = { url: LIST, fixture: 'rippling-rippling-list.json' };
const details = (ids: string[]): FakeRoute[] =>
  ids.map((id) => ({ url: `${LIST}/${id}`, fixture: `rippling-rippling-job-${id}.json` }));

describe('rippling', () => {
  it('folds the per-location rows into one job and fetches each job once', async () => {
    const http = fakeHttp([list, ...details([MULTI, SINGLE])]);
    const jobs = await createRipplingAdapter(http, fast).fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    // Four rows in the list, two jobs.
    expect(urlsOf(http)).toEqual([LIST, `${LIST}/${MULTI}`, `${LIST}/${SINGLE}`]);
    expect(jobs.map((j) => j.sourceId)).toEqual([MULTI, SINGLE]);
    expect(jobs[0]?.locationText).toContain('SC; NC; VA');
    expect(jobs[1]).toMatchObject({
      title: 'Senior Engineering Manager, Travel',
      locationText: 'New York, NY',
      department: 'Engineering',
      employmentType: 'Salaried, full-time',
      salaryMin: 207000,
      salaryMax: 345000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      applyUrl: `https://ats.rippling.com/rippling/jobs/${SINGLE}`,
      // "2026-10-22T04:33:44.142000-07:00"
      postedAt: '2026-10-22T11:33:44.142Z',
    });
  });

  it('fails the whole fetch when one detail is missing', async () => {
    const http = fakeHttp([list, ...details([MULTI])]);
    await expect(createRipplingAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('counts jobs, not rows, against the detail cap', async () => {
    const two = fakeHttp([list, ...details([MULTI, SINGLE])]);
    expect(await createRipplingAdapter(two, { ...fast, maxDetails: 2 }).fetch(ref)).toHaveLength(2);
    const one = fakeHttp([list, ...details([MULTI, SINGLE])]);
    await expect(
      createRipplingAdapter(one, { ...fast, maxDetails: 1 }).fetch(ref),
    ).rejects.toBeInstanceOf(DetailCapError);
    expect(urlsOf(one)).toEqual([LIST]);
  });

  it('returns null for an unknown board', async () => {
    expect(await createRipplingAdapter(fakeHttp([]), fast).fetch(ref)).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    // The paginated v2 shape is a different response and must not be read as "no jobs".
    const body = '{"items":[],"page":0,"pageSize":20,"totalItems":0,"totalPages":0}';
    const http = fakeHttp([{ url: LIST, body }]);
    await expect(createRipplingAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(
      FeedShapeError,
    );
  });

  it.each([
    [`https://ats.rippling.com/rippling/jobs/${SINGLE}`, 'rippling'],
    ['<a href="https://ats.rippling.com/acme-labs/jobs">Careers</a>', 'acme-labs'],
    ['https://ats.rippling.com/en-GB/acme/jobs', 'acme'],
    ['https://www.rippling.com/careers/open-roles', null],
    ['https://ats.rippling.com/', null],
    ['https://jobs.ashbyhq.com/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = createRipplingAdapter(fakeHttp([]), fast).detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: expected, url: null });
  });
});
