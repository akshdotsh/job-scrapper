// Fixtures: real responses for Sportradar (104 postings at capture time, so two pages). Each
// page is trimmed to two postings; the four posting details are whole.
import { describe, expect, it } from 'vitest';
import {
  createSmartRecruitersAdapter,
  DetailCapError,
  FeedShapeError,
  IncompleteFeedError,
} from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const BASE = 'https://api.smartrecruiters.com/v1/companies/Sportradar/postings';
const PAGE_0 = `${BASE}?limit=100&offset=0`;
const PAGE_1 = `${BASE}?limit=100&offset=100`;
const IDS = ['744000164311589', '744000164006799', '744000132781925', '744000132781909'];

const pages: FakeRoute[] = [
  { url: PAGE_0, fixture: 'smartrecruiters-sportradar-page-0.json' },
  { url: PAGE_1, fixture: 'smartrecruiters-sportradar-page-100.json' },
];
const details = (ids: string[]): FakeRoute[] =>
  ids.map((id) => ({
    url: `${BASE}/${id}`,
    fixture: `smartrecruiters-sportradar-posting-${id}.json`,
  }));

describe('smartrecruiters', () => {
  it('reads every page, then one detail per posting', async () => {
    const http = fakeHttp([...pages, ...details(IDS)]);
    const jobs = await createSmartRecruitersAdapter(http).fetchJobs('Sportradar');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(urlsOf(http)).toEqual([PAGE_0, PAGE_1, ...IDS.map((id) => `${BASE}/${id}`)]);
    expect(jobs.map((j) => j.sourceId)).toEqual(IDS);
    expect(jobs[0]).toMatchObject({
      title: 'Senior Product Lead (m/f/d)',
      locationText: 'Vienna, Austria',
      remoteHint: false,
      workplaceType: 'onsite',
      employmentType: 'Full-time',
      countryHint: 'AT',
      applyUrl:
        'https://jobs.smartrecruiters.com/Sportradar/744000164311589-senior-product-lead-m-f-d-',
      postedAt: '2026-11-30T14:06:55.115Z',
    });
    expect(jobs[0]?.descriptionHtml).toMatch(/^<h3>Company Description<\/h3>/);
    expect(jobs[0]?.descriptionHtml).toContain('<h3>Job Description</h3>');
    // The empty Qualifications section is left out.
    expect(jobs[0]?.descriptionHtml).not.toContain('<h3>Qualifications</h3>');
  });

  it('fails the whole fetch when one detail is missing', async () => {
    const http = fakeHttp([...pages, ...details(IDS.slice(0, 3))]);
    await expect(createSmartRecruitersAdapter(http).fetchJobs('Sportradar')).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('fails the whole fetch when a later page is missing', async () => {
    const http = fakeHttp([pages[0] as FakeRoute, ...details(IDS)]);
    await expect(createSmartRecruitersAdapter(http).fetchJobs('Sportradar')).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('refuses a list over the detail cap before spending any detail request', async () => {
    const http = fakeHttp([...pages, ...details(IDS)]);
    const adapter = createSmartRecruitersAdapter(http, { maxDetails: 50 });
    await expect(adapter.fetchJobs('Sportradar')).rejects.toBeInstanceOf(DetailCapError);
    expect(urlsOf(http)).toEqual([PAGE_0]);
  });

  it('returns null on 404', async () => {
    expect(await createSmartRecruitersAdapter(fakeHttp([])).fetchJobs('Nobody')).toBeNull();
  });

  it('returns an empty list for an unknown company, as the live API answers', async () => {
    // Body copied from the live answer for a made-up company id.
    const url =
      'https://api.smartrecruiters.com/v1/companies/NoSuchCompanyZzz12345/postings?limit=100&offset=0';
    const http = fakeHttp([{ url, body: '{"offset":0,"limit":100,"totalFound":0,"content":[]}' }]);
    expect(await createSmartRecruitersAdapter(http).fetchJobs('NoSuchCompanyZzz12345')).toEqual([]);
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createSmartRecruitersAdapter(fakeHttp([{ url: PAGE_0, body: '{"postings":[]}' }]));
    await expect(odd.fetchJobs('Sportradar')).rejects.toBeInstanceOf(FeedShapeError);
  });

  it.each([
    [
      'https://jobs.smartrecruiters.com/Sportradar/744000164311589-senior-product-lead',
      'Sportradar',
    ],
    ['<a href="https://careers.smartrecruiters.com/BoschGroup">Jobs</a>', 'BoschGroup'],
    ['https://api.smartrecruiters.com/v1/companies/Visa/postings', 'Visa'],
    ['https://jobs.smartrecruiters.com/external-referrals/company/Sportradar/publication/x', null],
    ['https://www.smartrecruiters.com/blog', null],
    ['https://boards.greenhouse.io/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(createSmartRecruitersAdapter(fakeHttp([])).detect(input)).toBe(expected);
  });
});
