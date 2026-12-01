// Fixtures: two real consecutive pages (the second fetched with the first page's nextCursor),
// trimmed to three and two jobs.
import { describe, expect, it } from 'vitest';
import { createJobicyAdapter, FeedShapeError, IncompleteFeedError } from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const URL = 'https://jobicy.com/api/jobs';
const CURSOR =
  'AwAAAABrDc6VAAAAAGsM8VAAAAAAAAJoPJGStyjVOt7ULMvdFdHp_0xjGsH--7hP_G6cSgT0AUpIZg1kSi65idQiVD3ESSq-TSGiPXZk0dX9G3woqDscRGA';
const PAGE_2 = `${URL}?cursor=${CURSOR}`;
const ref = { slug: null, url: null };

const page1: FakeRoute = { url: URL, fixture: 'jobicy-page-1.json' };
const page2: FakeRoute = { url: PAGE_2, fixture: 'jobicy-page-2.json' };

describe('jobicy', () => {
  it('is a board that credits Jobicy and has no detect()', () => {
    const adapter = createJobicyAdapter(fakeHttp([]));
    expect(adapter).toMatchObject({ provider: 'jobicy', kind: 'board', attribution: 'Jobicy' });
    expect(adapter.detect).toBeUndefined();
  });

  it('maps the fixture to RawJob', async () => {
    const jobs = await createJobicyAdapter(fakeHttp([page1]), { maxPages: 1 }).fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      sourceId: '165021',
      title: 'Head of Demand Generation',
      locationText: 'USA',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Marketing & Sales',
      employmentType: 'Full-Time',
      salaryMin: 250000,
      salaryMax: 300000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      // The job's page on Jobicy, as its terms ask.
      applyUrl: 'https://jobicy.com/jobs/165021-head-of-demand-generation',
      postedAt: '2026-11-30T14:48:02.000Z',
      company: { name: 'Tremendous', website: null },
    });
    expect(jobs[2]).toMatchObject({ salaryMin: null, salaryCurrency: null, salaryPeriod: null });
  });

  it('follows nextCursor and stops at maxPages', async () => {
    const http = fakeHttp([page1, page2]);
    const jobs = await createJobicyAdapter(http, { maxPages: 2 }).fetch(ref);
    expect(urlsOf(http)).toEqual([URL, PAGE_2]);
    expect(jobs?.map((j) => j.sourceId)).toEqual([
      '165021',
      '165020',
      '165011',
      '157751',
      '157742',
    ]);
  });

  it('stops when the feed says there is no more', async () => {
    // Hand-written minimal last page, per the documented contract (hasMore false, null cursor).
    const last: FakeRoute = { url: PAGE_2, body: '{"jobs":[],"nextCursor":null,"hasMore":false}' };
    const http = fakeHttp([page1, last]);
    const jobs = await createJobicyAdapter(http).fetch(ref);
    expect(urlsOf(http)).toEqual([URL, PAGE_2]);
    expect(jobs).toHaveLength(3);
  });

  it('fails the whole fetch when a later page is missing', async () => {
    await expect(createJobicyAdapter(fakeHttp([page1])).fetch(ref)).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('returns null on 404', async () => {
    expect(await createJobicyAdapter(fakeHttp([])).fetch(ref)).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createJobicyAdapter(
      fakeHttp([{ url: URL, body: '{"success":false,"statusCode":400}' }]),
    );
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });
});
