import { describe, expect, it } from 'vitest';
import { extractJsonLdJobs, findJobsInJson, parseSitemap, sitemapJobUrls } from '../src/index';
import { readFixture } from './helpers';

const PAGE = 'https://acme.test/careers';

describe('extractJsonLdJobs (synthetic page)', () => {
  it('finds postings in single objects, arrays, @graph and ItemList, and skips broken blocks', async () => {
    const jobs = extractJsonLdJobs(await readFixture('synthetic-careers-jsonld.html'), PAGE);
    expect(jobs.map((j) => j.title)).toEqual([
      'Propulsion Engineer',
      'Support Specialist',
      'Office Manager',
      'Flight Software Engineer',
      'Launch Operations Intern',
    ]);
    expect(new Set(jobs.map((j) => j.sourceId)).size).toBe(jobs.length);
    for (const job of jobs) expect(job.applyUrl).toMatch(/^https:\/\//);
  });

  it('maps every field of a full posting', async () => {
    const [job] = extractJsonLdJobs(await readFixture('synthetic-careers-jsonld.html'), PAGE);
    expect(job).toEqual({
      sourceId: 'ENG-101',
      title: 'Propulsion Engineer',
      descriptionHtml: '<p>Design and test <strong>engines</strong> for small launch vehicles.</p>',
      locationText: 'Toulouse, Occitanie, FR; Bremen, Germany',
      remoteHint: null,
      department: null,
      employmentType: 'FULL_TIME, CONTRACTOR',
      salaryText: null,
      salaryMin: 65000,
      salaryMax: 85000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
      applyUrl: 'https://acme.test/careers/eng-101',
      postedAt: '2026-11-03T00:00:00.000Z',
      workplaceType: null,
      countryHint: 'FR',
      company: {
        name: 'Acme Rockets',
        website: 'https://acme.test/',
        logoUrl: 'https://acme.test/img/logo.png',
      },
    });
  });

  it('reads TELECOMMUTE, applicantLocationRequirements and an hourly salary', async () => {
    const jobs = extractJsonLdJobs(await readFixture('synthetic-careers-jsonld.html'), PAGE);
    expect(jobs[1]).toMatchObject({
      // No identifier: the posting URL is the id. http is upgraded for the apply link.
      sourceId: 'https://acme.test/careers/support-specialist',
      applyUrl: 'https://acme.test/careers/support-specialist',
      locationText: 'Remote (India, Sri Lanka)',
      remoteHint: true,
      workplaceType: 'remote',
      countryHint: 'India',
      employmentType: 'PART_TIME',
      salaryMin: 45,
      salaryMax: 45,
      salaryCurrency: 'USD',
      salaryPeriod: 'hour',
      postedAt: '2026-11-18T03:00:00.000Z',
      company: { name: 'Acme Rockets', website: null, logoUrl: null },
    });
  });

  it('falls back to a hash of title and location when there is no identifier or url', async () => {
    const html = await readFixture('synthetic-careers-jsonld.html');
    const job = extractJsonLdJobs(html, PAGE)[2];
    expect(job).toMatchObject({
      title: 'Office Manager',
      locationText: 'Baner Road, Pune, India',
      descriptionHtml: '<p>Keep the Pune office running.</p>', // was entity-escaped
      salaryText: 'Competitive, paid monthly',
      salaryMin: null,
      applyUrl: PAGE,
      company: null,
    });
    expect(job?.sourceId).toMatch(/^[0-9a-f]{32}$/);
    // Stable across runs and pages: the worker relies on it to recognise the same job.
    expect(extractJsonLdJobs(html, 'https://acme.test/other')[2]?.sourceId).toBe(job?.sourceId);
  });

  it('reads identifier objects, numeric identifiers and a bare-number salary', async () => {
    const jobs = extractJsonLdJobs(await readFixture('synthetic-careers-jsonld.html'), PAGE);
    expect(jobs[3]).toMatchObject({
      sourceId: 'SW-7',
      locationText: 'Remote, US',
      remoteHint: true,
      countryHint: 'US',
    });
    expect(jobs[3]?.descriptionHtml).toContain('Mostly Rust.');
    expect(jobs[4]).toMatchObject({
      sourceId: '4242',
      employmentType: 'INTERN',
      salaryMin: 1200,
      salaryMax: 1200,
      applyUrl: 'https://acme.test/careers/launch-ops-intern',
    });
  });

  it('returns nothing for a page without JSON-LD or with only broken JSON-LD', async () => {
    expect(extractJsonLdJobs(await readFixture('synthetic-careers-plain.html'), PAGE)).toEqual([]);
    expect(
      extractJsonLdJobs('<script type="application/ld+json">{not json</script>', PAGE),
    ).toEqual([]);
  });

  it('uses the page URL as the id of a lone posting on a job detail page', async () => {
    const html = await readFixture('synthetic-job-page.html');
    const url = 'https://acme.test/careers/avionics-technician';
    expect(extractJsonLdJobs(html, url)[0]?.sourceId).toMatch(/^[0-9a-f]{32}$/);
    expect(extractJsonLdJobs(html, url, { pageIsPosting: true })[0]).toMatchObject({
      sourceId: url,
      applyUrl: url,
      title: 'Avionics Technician',
    });
  });
});

describe('extractJsonLdJobs (real captures)', () => {
  it('reads an Ashby-hosted posting', async () => {
    const url = 'https://jobs.ashbyhq.com/ramp/f564dcf9-9390-4a3f-896f-8047a5086040';
    const jobs = extractJsonLdJobs(await readFixture('real-ashby-ramp-posting.html'), url);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      sourceId: 'f564dcf9-9390-4a3f-896f-8047a5086040',
      title: 'Software Engineer, Android',
      locationText: 'New York City, NY, USA',
      remoteHint: true,
      workplaceType: 'remote',
      countryHint: 'USA',
      employmentType: 'FULL_TIME',
      salaryMin: 189000,
      salaryMax: 330000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      postedAt: '2025-07-31T00:00:00.000Z',
      applyUrl: url,
      company: { name: 'Ramp', website: 'https://ramp.com/' },
    });
    expect(jobs[0]?.descriptionHtml).toMatch(/^<h1><strong>About Ramp<\/strong><\/h1>/);
  });

  it('reads a Lever-hosted posting whose address fields are mostly null', async () => {
    const url = 'https://jobs.lever.co/spotify/2a55d6c9-c564-443a-be3e-a3851db5a93b';
    const jobs = extractJsonLdJobs(await readFixture('real-lever-spotify-posting.html'), url, {
      pageIsPosting: true,
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      sourceId: url,
      title: 'Account Executive - Commercial, Spotify Technology',
      locationText: 'New York, NY',
      remoteHint: null,
      countryHint: null,
      employmentType: 'Permanent',
      salaryMin: null,
      postedAt: '2026-10-23T00:00:00.000Z',
      applyUrl: url,
    });
    expect(jobs[0]?.company?.name).toBe('Spotify');
    expect(jobs[0]?.descriptionHtml.length).toBeGreaterThan(500);
  });
});

describe('sitemapJobUrls', () => {
  it('keeps URLs that look like individual job pages', async () => {
    expect(sitemapJobUrls(await readFixture('synthetic-sitemap.xml'))).toEqual([
      'https://acme.test/careers/avionics-technician',
      'https://acme.test/careers/test-engineer?ref=sitemap&lang=en',
      'https://acme.test/jobs/1234',
      'https://acme.test/company/positions/chief-of-staff',
      'https://acme.test/job/9',
      'https://acme.test/openings/designer',
    ]);
  });

  it('returns the children of a sitemap index separately', async () => {
    const xml = await readFixture('synthetic-sitemap-index.xml');
    expect(sitemapJobUrls(xml)).toEqual([]);
    expect(parseSitemap(xml)).toEqual({
      urls: [],
      sitemaps: [
        'https://acme.test/sitemap-pages.xml',
        'https://acme.test/sitemap-blog.xml',
        'https://acme.test/sitemap-products.xml',
        'https://acme.test/sitemap-careers.xml',
      ],
    });
  });

  it('handles a single-entry sitemap, an empty one and things that are not sitemaps', () => {
    const one =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://acme.test/jobs/1</loc></url></urlset>';
    expect(sitemapJobUrls(one)).toEqual(['https://acme.test/jobs/1']);
    expect(sitemapJobUrls('<urlset></urlset>')).toEqual([]);
    expect(sitemapJobUrls('<html><body><h1>404 Not Found</h1></body></html>')).toEqual([]);
    expect(sitemapJobUrls('')).toEqual([]);
  });
});

describe('findJobsInJson', () => {
  const ENDPOINT = 'https://acme.test/api/v2/openings';

  it('finds the nested jobs array, not the longer list of departments', async () => {
    const body: unknown = JSON.parse(await readFixture('synthetic-jobs-api.json'));
    const jobs = findJobsInJson(body, ENDPOINT);
    expect(jobs?.map((j) => j.title)).toEqual([
      'Backend Engineer',
      'Product Designer',
      'Account Executive',
    ]); // the entry without a link is dropped
    expect(jobs?.[0]).toEqual({
      sourceId: '9001',
      title: 'Backend Engineer',
      descriptionHtml: '<p>Build the booking API.</p>',
      locationText: 'Berlin, Germany',
      remoteHint: null,
      department: 'Engineering',
      employmentType: 'Full-time',
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      applyUrl: 'https://acme.test/careers/9001-backend-engineer', // resolved against the endpoint
      postedAt: '2026-11-20T09:00:00.000Z',
    });
    expect(jobs?.[1]).toMatchObject({
      sourceId: '9002',
      locationText: 'London; Lisbon, Portugal',
      department: 'Design',
      remoteHint: true,
      postedAt: '2026-11-18T11:06:40.000Z', // 1795000000, epoch seconds
      applyUrl: 'https://acme.test/careers/9002-product-designer',
    });
    expect(jobs?.[2]).toMatchObject({
      locationText: 'Mumbai',
      applyUrl: 'https://acme.test/careers/9003-account-executive',
    });
  });

  it('accepts a top-level array and falls back to the URL as the id', () => {
    const jobs = findJobsInJson([
      { jobTitle: 'Data Analyst', link: 'https://acme.test/jobs/data-analyst' },
      { position: 'Recruiter', href: 'https://acme.test/jobs/recruiter', location: 'Remote' },
    ]);
    expect(jobs).toHaveLength(2);
    expect(jobs?.[0]).toMatchObject({
      sourceId: 'https://acme.test/jobs/data-analyst',
      title: 'Data Analyst',
    });
    expect(jobs?.[1]).toMatchObject({ title: 'Recruiter', remoteHint: true });
  });

  it('drops relative links when there is no endpoint to resolve them against', () => {
    expect(findJobsInJson([{ title: 'Engineer', url: '/jobs/1' }])).toBeNull();
    expect(findJobsInJson([{ title: 'Engineer', url: '/jobs/1' }], ENDPOINT)).toHaveLength(1);
  });

  it('prefers a list with real title fields over a longer list of named things', () => {
    const jobs = findJobsInJson({
      links: [
        { name: 'Home', url: 'https://acme.test/' },
        { name: 'About', url: 'https://acme.test/about' },
        { name: 'Blog', url: 'https://acme.test/blog' },
      ],
      results: [{ title: 'Welder', url: 'https://acme.test/jobs/welder', location: 'Pune' }],
    });
    expect(jobs?.map((j) => j.title)).toEqual(['Welder']);
  });

  it('looks at most three levels down', () => {
    const list = [{ title: 'Engineer', url: 'https://acme.test/jobs/1' }];
    expect(findJobsInJson({ a: { b: { jobs: list } } })).toHaveLength(1);
    expect(findJobsInJson({ a: { b: { c: { jobs: list } } } })).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'jobs'],
    ['an empty list', []],
    ['an object with an empty jobs list', { jobs: [] }],
    ['a list of strings', ['Engineer', 'Designer']],
    ['objects with a title and nothing else', [{ title: 'Engineer' }, { title: 'Designer' }]],
    ['objects with no title-like field', [{ id: 1, url: 'https://acme.test/x' }]],
  ])('returns null for %s', (_label, body) => {
    expect(findJobsInJson(body, ENDPOINT)).toBeNull();
  });
});
