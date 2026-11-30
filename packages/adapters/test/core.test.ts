import { describe, expect, it } from 'vitest';
import {
  createAshbyAdapter,
  createGreenhouseAdapter,
  createHttpClient,
  createLeverAdapter,
  createRegistry,
  FeedShapeError,
  HttpError,
  type RawJob,
} from '../src/index';
import { fakeHttp } from '../src/testing';

const GH_URL = 'https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true';
const LEVER_URL = 'https://api.lever.co/v0/postings/spotify?mode=json';
const LEVER_EU_URL = 'https://api.eu.lever.co/v0/postings/spotify?mode=json';
const ASHBY_URL = 'https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true';

function expectWellFormed(jobs: RawJob[]) {
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) {
    expect(job.sourceId).not.toBe('');
    expect(job.title).not.toBe('');
    expect(job.applyUrl).toMatch(/^https:\/\//);
    expect(job.descriptionHtml.length).toBeGreaterThan(50);
    if (job.postedAt !== null) expect(new Date(job.postedAt).toISOString()).toBe(job.postedAt);
  }
  expect(new Set(jobs.map((j) => j.sourceId)).size).toBe(jobs.length);
}

describe('greenhouse', () => {
  const http = fakeHttp([{ url: GH_URL, fixture: 'greenhouse-figma.json' }]);
  const adapter = createGreenhouseAdapter(http);

  it('maps the fixture to RawJob', async () => {
    const jobs = await adapter.fetchJobs('figma');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    const first = jobs[0];
    expect(first).toMatchObject({
      sourceId: '5426468004',
      title: 'Account Executive, Enterprise',
      department: 'Sales',
      locationText: 'San Francisco, CA • New York, NY • United States',
      applyUrl: 'https://boards.greenhouse.io/figma/jobs/5426468004?gh_jid=5426468004',
    });
    expect(first?.postedAt).toBe('2025-01-28T23:57:29.000Z');
  });

  it('decodes the entity-escaped description into real HTML', async () => {
    const jobs = await adapter.fetchJobs('figma');
    expect(jobs?.[0]?.descriptionHtml).toMatch(/^<div class="content-intro">/);
    expect(jobs?.[0]?.descriptionHtml).not.toContain('&lt;');
  });

  it('returns null for an unknown slug', async () => {
    expect(await adapter.fetchJobs('no-such-company')).toBeNull();
  });

  it('throws on a shape it does not recognise instead of returning an empty list', async () => {
    const odd = createGreenhouseAdapter(fakeHttp([{ url: GH_URL, body: '{"positions":[]}' }]));
    await expect(odd.fetchJobs('figma')).rejects.toBeInstanceOf(FeedShapeError);
  });

  it('throws on a server error', async () => {
    const down = createGreenhouseAdapter(fakeHttp([{ url: GH_URL, status: 403, body: 'no' }]));
    await expect(down.fetchJobs('figma')).rejects.toBeInstanceOf(HttpError);
  });

  it.each([
    ['https://boards.greenhouse.io/figma', 'figma'],
    ['https://job-boards.greenhouse.io/acme/jobs/123', 'acme'],
    ['https://job-boards.eu.greenhouse.io/acmeeu', 'acmeeu'],
    ['<iframe src="https://boards.greenhouse.io/embed/job_board?for=acme_inc&b=x">', 'acme_inc'],
    ['<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>', 'acme'],
    ['https://jobs.lever.co/acme', null],
    ['<p>We use greenhouse</p>', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(adapter.detect(input)).toBe(expected);
  });
});

describe('lever', () => {
  it('maps the fixture to RawJob, including workplace type and salary range', async () => {
    const adapter = createLeverAdapter(
      fakeHttp([{ url: LEVER_URL, fixture: 'lever-spotify.json' }]),
    );
    const jobs = await adapter.fetchJobs('spotify');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);

    expect(jobs[0]).toMatchObject({
      title: 'Account Executive - Commercial, Spotify Technology',
      locationText: 'New York, NY',
      workplaceType: 'hybrid',
      remoteHint: false,
      countryHint: 'US',
      employmentType: 'Permanent',
      applyUrl: 'https://jobs.lever.co/spotify/2a55d6c9-c564-443a-be3e-a3851db5a93b',
    });
    expect(jobs[0]?.descriptionHtml).toContain("<h3>What You'll Do</h3>");

    expect(jobs.filter((j) => j.workplaceType === 'remote').every((j) => j.remoteHint)).toBe(true);
    const paid = jobs.find((j) => j.salaryMin !== null);
    expect(paid).toMatchObject({
      salaryMin: 75645,
      salaryMax: 94556,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
    });
  });

  it('falls back to the EU host when the global host answers 404', async () => {
    const http = fakeHttp([{ url: LEVER_EU_URL, fixture: 'lever-spotify.json' }]);
    const jobs = await createLeverAdapter(http).fetchJobs('spotify');
    expect(jobs?.length).toBeGreaterThan(0);
    expect(http.calls.map((c) => c.url)).toEqual([LEVER_URL, LEVER_EU_URL]);
  });

  it('returns null when both hosts answer 404', async () => {
    expect(await createLeverAdapter(fakeHttp([])).fetchJobs('nobody')).toBeNull();
  });

  it.each([
    ['https://jobs.lever.co/Acme-Inc/abc', 'Acme-Inc'],
    ['<a href="https://jobs.eu.lever.co/acme">Jobs</a>', 'acme'],
    ['https://boards.greenhouse.io/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(createLeverAdapter(fakeHttp([])).detect(input)).toBe(expected);
  });
});

describe('ashby', () => {
  it('maps the fixture to RawJob with structured salary', async () => {
    const adapter = createAshbyAdapter(fakeHttp([{ url: ASHBY_URL, fixture: 'ashby-ramp.json' }]));
    const jobs = await adapter.fetchJobs('ramp');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs[0]).toMatchObject({
      salaryMin: 211400,
      salaryMax: 290600,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      salaryText: '$211.4K - $290.6K',
    });
    expect(jobs[0]?.applyUrl).toMatch(/^https:\/\/jobs\.ashbyhq\.com\/ramp\//);
  });

  it('reads remote and country from the Linear fixture', async () => {
    const url = 'https://api.ashbyhq.com/posting-api/job-board/linear?includeCompensation=true';
    const adapter = createAshbyAdapter(fakeHttp([{ url, fixture: 'ashby-linear.json' }]));
    const jobs = await adapter.fetchJobs('linear');
    expect(jobs?.[0]).toMatchObject({
      title: 'Senior / Staff Fullstack Engineer',
      locationText: 'Europe',
      remoteHint: true,
      workplaceType: 'remote',
      countryHint: 'European Union',
      employmentType: 'FullTime',
      salaryMin: null,
    });
  });

  it('skips jobs where isListed is false', async () => {
    const body = JSON.stringify({
      jobs: [
        { id: 'a', title: 'Listed', isListed: true, jobUrl: 'https://jobs.ashbyhq.com/x/a' },
        { id: 'b', title: 'Hidden', isListed: false, jobUrl: 'https://jobs.ashbyhq.com/x/b' },
      ],
    });
    const url = 'https://api.ashbyhq.com/posting-api/job-board/x?includeCompensation=true';
    const jobs = await createAshbyAdapter(fakeHttp([{ url, body }])).fetchJobs('x');
    expect(jobs?.map((j) => j.title)).toEqual(['Listed']);
  });

  it.each([
    ['https://jobs.ashbyhq.com/linear/d3bc1ced', 'linear'],
    ['https://jobs.ashbyhq.com/Acme%20Labs', 'Acme Labs'],
    ['https://jobs.lever.co/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(createAshbyAdapter(fakeHttp([])).detect(input)).toBe(expected);
  });
});

describe('registry', () => {
  const registry = createRegistry(fakeHttp([{ url: GH_URL, fixture: 'greenhouse-figma.json' }]));

  it('fetches through the general SourceAdapter form', async () => {
    const jobs = await registry.get('greenhouse')?.fetch({ slug: 'figma', url: null });
    expect(jobs?.length).toBeGreaterThan(0);
  });

  it('detects the ATS behind a careers page', () => {
    expect(registry.detect('<a href="https://jobs.ashbyhq.com/linear">Careers</a>')).toEqual({
      provider: 'ashby',
      slug: 'linear',
      url: null,
    });
    expect(registry.detect('<p>No ATS here</p>')).toBeNull();
  });

  it('has no adapter for sites whose terms ban scraping', () => {
    for (const banned of ['linkedin', 'indeed', 'glassdoor', 'naukri', 'remotive', 'himalayas']) {
      expect(registry.get(banned)).toBeUndefined();
    }
  });
});

describe('http client', () => {
  const response = (status: number, body = '{}') => new Response(body, { status });

  it('retries a 500 three times with backoff, then gives up', async () => {
    let calls = 0;
    const http = createHttpClient({
      minDelayMs: 0,
      fetch: async () => {
        calls += 1;
        return response(500);
      },
    });
    await expect(http.request('https://example.com/feed')).rejects.toBeInstanceOf(HttpError);
    expect(calls).toBe(4);
  });

  it('recovers when a retry succeeds', async () => {
    let calls = 0;
    const http = createHttpClient({
      minDelayMs: 0,
      fetch: async () => {
        calls += 1;
        return calls < 3 ? response(502) : response(200, '{"ok":true}');
      },
    });
    expect((await http.request('https://example.com/feed')).text).toBe('{"ok":true}');
  });

  it('does not retry a 429', async () => {
    let calls = 0;
    const http = createHttpClient({
      minDelayMs: 0,
      fetch: async () => {
        calls += 1;
        return response(429);
      },
    });
    await expect(http.request('https://example.com/feed')).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
  });

  it('sends a User-Agent that names the site and a contact email', async () => {
    let seen = '';
    const http = createHttpClient({
      fetch: async (_url, init) => {
        seen = new Headers(init?.headers).get('User-Agent') ?? '';
        return response(200);
      },
    });
    await http.request('https://example.com/feed');
    expect(seen).toMatch(/^BranchRolesBot\/1\.0 \(\+https?:\/\/.+\/bot; .+@.+\)$/);
  });
});
