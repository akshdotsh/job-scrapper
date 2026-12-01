// Fixture: real response for Makersite GmbH, trimmed to two offers.
import { describe, expect, it } from 'vitest';
import { createRecruiteeAdapter, FeedShapeError, HttpError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://makersitegmbh.recruitee.com/api/offers/';

describe('recruitee', () => {
  const adapter = createRecruiteeAdapter(
    fakeHttp([{ url: URL, fixture: 'recruitee-makersitegmbh.json' }]),
  );

  it('maps the fixture to RawJob with structured salary', async () => {
    const jobs = await adapter.fetchJobs('makersitegmbh');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      sourceId: '2839793',
      title: 'Senior Python Backend Engineer (m/f/x)',
      locationText: 'Remote job; Berlin, Germany',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Technology',
      employmentType: 'fulltime_permanent',
      salaryMin: 75000,
      salaryMax: 85000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
      // The company's own domain, as the feed gives it.
      applyUrl: 'https://makersite.io/o/senior-python-backend-engineer-mfx-3',
      postedAt: '2026-11-25T07:53:59.000Z',
      countryHint: 'DE',
    });
    expect(jobs[0]?.descriptionHtml).toContain('<h3>Requirements</h3>');
    expect(jobs[1]).toMatchObject({ workplaceType: 'hybrid', remoteHint: false, salaryMin: null });
  });

  it('skips offers that are not published', async () => {
    const body = JSON.stringify({
      offers: [
        { id: 1, title: 'Open', status: 'published', careers_url: 'https://x.recruitee.com/o/a' },
        { id: 2, title: 'Draft', status: 'draft', careers_url: 'https://x.recruitee.com/o/b' },
      ],
    });
    const jobs = await createRecruiteeAdapter(
      fakeHttp([{ url: 'https://x.recruitee.com/api/offers/', body }]),
    ).fetchJobs('x');
    expect(jobs?.map((j) => j.title)).toEqual(['Open']);
  });

  it('returns null for an unknown company', async () => {
    expect(await adapter.fetchJobs('no-such-company')).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createRecruiteeAdapter(fakeHttp([{ url: URL, body: '{"jobs":[]}' }]));
    await expect(odd.fetchJobs('makersitegmbh')).rejects.toBeInstanceOf(FeedShapeError);
  });

  it('throws once the endpoint starts asking for a company token (401)', async () => {
    const closed = createRecruiteeAdapter(fakeHttp([{ url: URL, status: 401, body: '{}' }]));
    await expect(closed.fetchJobs('makersitegmbh')).rejects.toBeInstanceOf(HttpError);
  });

  it.each([
    ['https://makersitegmbh.recruitee.com/o/senior-python-backend-engineer', 'makersitegmbh'],
    ['<script src="https://acme.recruitee.com/embed.js"></script>', 'acme'],
    ['https://docs.recruitee.com/reference/authentication-1', null],
    ['https://recruitee.com/pricing', null],
    ['https://acme.jobs.personio.de/', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(adapter.detect(input)).toBe(expected);
  });
});
