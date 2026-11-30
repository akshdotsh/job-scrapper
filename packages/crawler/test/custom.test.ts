import { createHash } from 'node:crypto';
import { HttpError, type RawJob } from '@branchroles/adapters';
import { describe, expect, it } from 'vitest';
import {
  CrawlStopError,
  createCustomAdapter,
  CustomGiveUpError,
  pageToMarkdown,
  resolveCustomSource,
  SourceNotModified,
  type BrowserCapture,
  type CustomResolution,
  type PageExtractor,
} from '../src/index';
import {
  coreRegistry,
  fakeFetch,
  GREENHOUSE,
  html,
  instantFetcher,
  json,
  readFixture,
  type FakeReply,
} from './helpers';

const PAGE = 'https://acme.test/careers';
const ENDPOINT = 'https://acme.test/api/v2/openings';

/** SYNTHETIC job detail page: one JobPosting without identifier or url. */
const jobPage = (title: string): FakeReply =>
  html(
    `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title,
      description: `<p>${title} wanted.</p>`,
      jobLocation: {
        '@type': 'Place',
        address: { addressLocality: 'Toulouse', addressCountry: 'FR' },
      },
    })}</script></head><body><h1>${title}</h1></body></html>`,
  );

const sitemapOf = (urls: string[]): FakeReply => ({
  body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
    .map((u) => `<url><loc>${u}</loc></url>`)
    .join('')}</urlset>`,
  headers: { 'content-type': 'application/xml' },
});

function fakeBrowser(responses: { url: string; body: string }[], rendered = '') {
  const visited: string[] = [];
  const browser: BrowserCapture = {
    async capture(url) {
      visited.push(url);
      return { html: rendered, responses };
    },
  };
  return { browser, visited };
}

function fakeExtractor(jobs: Partial<RawJob>[]) {
  const inputs: { url: string; markdown: string; pageHash: string }[] = [];
  const extractor: PageExtractor = {
    async extract(input) {
      inputs.push(input);
      return jobs.map((job, i): RawJob => ({
        sourceId: `llm-${i}`,
        title: `Job ${i}`,
        descriptionHtml: '',
        locationText: '',
        remoteHint: null,
        department: null,
        employmentType: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        applyUrl: `/careers/job-${i}`,
        postedAt: null,
        ...job,
      }));
    },
  };
  return { extractor, inputs };
}

describe('resolveCustomSource: the page itself', () => {
  it('throws HttpError(404) when the page is gone', async () => {
    const fake = fakeFetch({});
    const { registry } = coreRegistry([]);
    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 404 });
  });

  it('throws SourceNotModified on a 304 and sends the stored validators', async () => {
    const fake = fakeFetch({
      [PAGE]: (call) =>
        call.headers.get('if-none-match') === '"abc"' ? { status: 304 } : html('<h1>changed</h1>'),
    });
    const { registry } = coreRegistry([]);
    await expect(
      resolveCustomSource(PAGE, {
        fetcher: instantFetcher(fake),
        registry,
        validators: { etag: '"abc"', lastModified: 'Mon, 02 Nov 2026 10:00:00 GMT' },
      }),
    ).rejects.toBeInstanceOf(SourceNotModified);
    expect(fake.calls.at(-1)?.headers.get('if-modified-since')).toBe(
      'Mon, 02 Nov 2026 10:00:00 GMT',
    );
    expect(fake.pages()).toEqual([PAGE]); // nothing else was fetched
  });

  it('lets a 403 stop the run', async () => {
    const fake = fakeFetch({ [PAGE]: { status: 403 } });
    const { registry } = coreRegistry([]);
    await expect(
      resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry }),
    ).rejects.toBeInstanceOf(CrawlStopError);
  });

  it('gives up when robots.txt disallows the page', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: 'User-agent: BranchRolesBot\nDisallow: /\n' },
      [PAGE]: html(await readFixture('synthetic-careers-jsonld.html')),
    });
    const { registry } = coreRegistry([]);
    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomGiveUpError);
    expect((error as CustomGiveUpError).reason).toContain('robots.txt');
    expect(fake.pages()).toEqual([]);
  });
});

describe('resolveCustomSource: saved JSON endpoint (step 0)', () => {
  it('reads jobs straight from a JSON endpoint', async () => {
    const fake = fakeFetch({
      [ENDPOINT]: {
        ...json(await readFixture('synthetic-jobs-api.json')),
        headers: { 'content-type': 'application/json; charset=utf-8', etag: 'W/"api-1"' },
      },
    });
    const { registry } = coreRegistry([]);
    const { browser, visited } = fakeBrowser([]);

    const result = await resolveCustomSource(ENDPOINT, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
    });

    expect(result.step).toBe('api');
    expect(result.endpoint).toBe(ENDPOINT);
    expect(result.etag).toBe('W/"api-1"');
    expect(result.jobs.map((j) => j.title)).toEqual([
      'Backend Engineer',
      'Product Designer',
      'Account Executive',
    ]);
    for (const job of result.jobs) expect(job.applyUrl).toMatch(/^https:\/\/acme\.test\/careers\//);
    expect(fake.pages()).toEqual([ENDPOINT]);
    expect(visited).toEqual([]);
  });

  it('gives up, rather than report zero jobs, when the JSON is not a job list', async () => {
    const fake = fakeFetch({ [ENDPOINT]: json({ error: 'moved', jobs: [] }) });
    const { registry } = coreRegistry([]);
    const error = await resolveCustomSource(ENDPOINT, {
      fetcher: instantFetcher(fake),
      registry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomGiveUpError);
    expect((error as CustomGiveUpError).reason).toContain('recognisable list of jobs');
  });
});

describe('resolveCustomSource: the ladder', () => {
  it('step 1: an embedded ATS wins, and nothing further down is tried', async () => {
    const fake = fakeFetch({
      // The same page also has JSON-LD and a sitemap: neither may be used.
      [PAGE]: {
        ...html(
          (await readFixture('synthetic-careers-jsonld.html')).replace(
            '<h1>Open roles</h1>',
            '<iframe src="https://boards.greenhouse.io/embed/job_board?for=acmerockets"></iframe>',
          ),
        ),
        headers: { 'content-type': 'text/html', etag: '"page-1"' },
      },
      'https://acme.test/sitemap.xml': sitemapOf(['https://acme.test/careers/one']),
    });
    const { registry } = coreRegistry([
      { url: GREENHOUSE('acmerockets'), fixture: 'greenhouse-figma.json' },
    ]);
    const { browser, visited } = fakeBrowser([]);
    const { extractor, inputs } = fakeExtractor([{}]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
      extractor,
    });

    expect(result.step).toBe('ats');
    expect(result.ats).toEqual({ provider: 'greenhouse', slug: 'acmerockets', url: null });
    expect(result.jobs).toHaveLength(4);
    expect(result.jobs[0]?.applyUrl).toMatch(/^https:\/\/boards\.greenhouse\.io\//);
    // The jobs came from the feed, not the page, so the page's validators must not be stored.
    expect(result).toMatchObject({ etag: null, lastModified: null });
    expect(fake.pages()).toEqual([PAGE]);
    expect(visited).toEqual([]);
    expect(inputs).toEqual([]);
  });

  it('step 1: an ATS link whose feed is 404 is ignored and the ladder continues', async () => {
    const fake = fakeFetch({
      [PAGE]: html(
        (await readFixture('synthetic-careers-jsonld.html')).replace(
          '<h1>Open roles</h1>',
          '<a href="https://jobs.lever.co/acme-old-board">Old board</a>',
        ),
      ),
    });
    const { registry, http } = coreRegistry([]);
    const result = await resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry });
    expect(http.calls.length).toBeGreaterThan(0);
    expect(result.step).toBe('jsonld');
  });

  it('step 1: a confirmed but empty board is "no openings", not a reason to crawl further', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-greenhouse-iframe.html')),
      'https://acme.test/sitemap.xml': sitemapOf(['https://acme.test/careers/one']),
    });
    const { registry } = coreRegistry([{ url: GREENHOUSE('acmerockets'), body: '{"jobs":[]}' }]);
    const { extractor, inputs } = fakeExtractor([{}]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      extractor,
    });
    expect(result).toMatchObject({
      step: 'ats',
      jobs: [],
      ats: { provider: 'greenhouse', slug: 'acmerockets' },
    });
    expect(fake.pages()).toEqual([PAGE]);
    expect(inputs).toEqual([]);
  });

  it('step 1: an embedded ATS that fails is a failed fetch, not a dead source', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-greenhouse-iframe.html')),
    });
    const { registry } = coreRegistry([
      { url: GREENHOUSE('acmerockets'), status: 401, body: 'unauthorised' },
    ]);
    const { extractor, inputs } = fakeExtractor([{}]);
    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      extractor,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).not.toBeInstanceOf(CustomGiveUpError);
    expect(inputs).toEqual([]);
  });

  it('step 2: JSON-LD on the page, with the page validators and absolute https apply links', async () => {
    const fake = fakeFetch({
      [PAGE]: {
        ...html(await readFixture('synthetic-careers-jsonld.html')),
        headers: {
          'content-type': 'text/html',
          etag: '"page-2"',
          'last-modified': 'Tue, 03 Nov 2026 09:00:00 GMT',
        },
      },
      'https://acme.test/sitemap.xml': sitemapOf(['https://acme.test/careers/one']),
    });
    const { registry } = coreRegistry([]);
    const { browser, visited } = fakeBrowser([]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
    });

    expect(result.step).toBe('jsonld');
    expect(result.jobs).toHaveLength(5);
    for (const job of result.jobs) expect(job.applyUrl).toMatch(/^https:\/\//);
    expect(result).toMatchObject({
      etag: '"page-2"',
      lastModified: 'Tue, 03 Nov 2026 09:00:00 GMT',
    });
    expect(result.ats).toBeUndefined();
    expect(fake.pages()).toEqual([PAGE]); // the sitemap was never requested
    expect(visited).toEqual([]);
  });

  it('step 3: job pages from the sitemap, each read for JSON-LD', async () => {
    const fake = fakeFetch({
      [PAGE]: {
        ...html(await readFixture('synthetic-careers-plain.html')),
        headers: { etag: '"p"' },
      },
      'https://acme.test/sitemap.xml': {
        body: await readFixture('synthetic-sitemap.xml'),
        headers: { 'content-type': 'application/xml' },
      },
      'https://acme.test/careers/avionics-technician': html(
        await readFixture('synthetic-job-page.html'),
      ),
      'https://acme.test/careers/test-engineer?ref=sitemap&lang=en': jobPage('Test Engineer'),
      'https://acme.test/jobs/1234': html('<h1>No structured data here</h1>'),
      'https://acme.test/job/9': jobPage('Machinist'),
      // /company/positions/chief-of-staff and /openings/designer are gone (404): just skipped.
    });
    const { registry } = coreRegistry([]);
    const { browser, visited } = fakeBrowser([]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
    });

    expect(result.step).toBe('sitemap');
    expect(result.jobs.map((j) => [j.title, j.sourceId, j.applyUrl])).toEqual([
      [
        'Avionics Technician',
        'https://acme.test/careers/avionics-technician',
        'https://acme.test/careers/avionics-technician',
      ],
      [
        'Test Engineer',
        'https://acme.test/careers/test-engineer?ref=sitemap&lang=en',
        'https://acme.test/careers/test-engineer?ref=sitemap&lang=en',
      ],
      ['Machinist', 'https://acme.test/job/9', 'https://acme.test/job/9'],
    ]);
    // A 304 on the careers page says nothing about the job pages: no validators to store.
    expect(result).toMatchObject({ etag: null, lastModified: null });
    expect(fake.pages()).not.toContain('https://acme.test/about');
    expect(fake.pages()).not.toContain('https://acme.test/careers/');
    expect(visited).toEqual([]);
  });

  it('step 3: follows one level of sitemap index, job-like children first', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      'https://acme.test/sitemap.xml': { body: await readFixture('synthetic-sitemap-index.xml') },
      'https://acme.test/sitemap-careers.xml': sitemapOf([
        'https://acme.test/careers/welder',
        'https://other-company.test/careers/not-ours',
      ]),
      'https://acme.test/sitemap-pages.xml': sitemapOf(['https://acme.test/about']),
      'https://acme.test/sitemap-blog.xml': sitemapOf(['https://acme.test/blog/hello']),
      'https://acme.test/careers/welder': jobPage('Welder'),
    });
    const { registry } = coreRegistry([]);
    const result = await resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry });

    expect(result.step).toBe('sitemap');
    expect(result.jobs.map((j) => j.title)).toEqual(['Welder']);
    const pages = fake.pages();
    expect(pages.indexOf('https://acme.test/sitemap-careers.xml')).toBe(2);
    expect(pages).not.toContain('https://acme.test/sitemap-products.xml'); // three children at most
    expect(pages).not.toContain('https://other-company.test/careers/not-ours');
  });

  it('step 3: reads at most 50 job pages per run', async () => {
    const urls = Array.from({ length: 60 }, (_, i) => `https://acme.test/jobs/${i + 1}`);
    const routes: Record<string, FakeReply> = {
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      'https://acme.test/sitemap.xml': sitemapOf(urls),
    };
    urls.forEach((url, i) => {
      routes[url] = jobPage(`Role ${i + 1}`);
    });
    const fake = fakeFetch(routes);
    const { registry } = coreRegistry([]);

    const result = await resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry });
    expect(result.jobs).toHaveLength(50);
    expect(fake.pages().filter((u) => u.includes('/jobs/'))).toHaveLength(50);
  });

  it('step 3: stops early when the first job pages carry no JSON-LD', async () => {
    const urls = Array.from({ length: 20 }, (_, i) => `https://acme.test/jobs/${i + 1}`);
    const routes: Record<string, FakeReply> = {
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      'https://acme.test/sitemap.xml': sitemapOf(urls),
    };
    for (const url of urls) routes[url] = html('<h1>A job, described only in prose</h1>');
    const fake = fakeFetch(routes);
    const { registry } = coreRegistry([]);

    await expect(
      resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry }),
    ).rejects.toBeInstanceOf(CustomGiveUpError);
    expect(fake.pages().filter((u) => u.includes('/jobs/'))).toHaveLength(5);
  });

  it('step 3: fails the run instead of returning a partial list when a job page errors', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      'https://acme.test/sitemap.xml': sitemapOf([
        'https://acme.test/jobs/1',
        'https://acme.test/jobs/2',
      ]),
      'https://acme.test/jobs/1': jobPage('Welder'),
      'https://acme.test/jobs/2': { status: 502 },
    });
    const { registry } = coreRegistry([]);
    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CustomGiveUpError);
    expect((error as Error).message).toContain('incomplete');
  });

  it('step 3: a 429 on a job page stops everything', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      'https://acme.test/sitemap.xml': sitemapOf([
        'https://acme.test/jobs/1',
        'https://acme.test/jobs/2',
        'https://acme.test/jobs/3',
      ]),
      'https://acme.test/jobs/1': jobPage('Welder'),
      'https://acme.test/jobs/2': { status: 429 },
      'https://acme.test/jobs/3': jobPage('Fitter'),
    });
    const { registry } = coreRegistry([]);
    await expect(
      resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry }),
    ).rejects.toBeInstanceOf(CrawlStopError);
    expect(fake.pages()).not.toContain('https://acme.test/jobs/3');
  });

  it("step 4: finds the page's own API in the browser and returns it as the endpoint", async () => {
    const api = await readFixture('synthetic-jobs-api.json');
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      [ENDPOINT]: {
        ...json(api),
        headers: { 'content-type': 'application/json', etag: '"api-7"' },
      },
    });
    const { registry } = coreRegistry([]);
    const { browser, visited } = fakeBrowser([
      { url: 'https://acme.test/static/config.json', body: '{"theme":"dark","links":[]}' },
      { url: 'https://cdn.acme.test/broken.json', body: '<html>not json</html>' },
      {
        // Titles and links, but nothing about it says "jobs": must not be mistaken for them.
        url: 'https://acme.test/api/v2/articles',
        body: JSON.stringify([
          { title: 'We raised a round', url: 'https://acme.test/blog/round' },
          { title: 'Launch recap', url: 'https://acme.test/blog/recap' },
        ]),
      },
      { url: ENDPOINT, body: api },
    ]);
    const { extractor, inputs } = fakeExtractor([{}]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
      extractor,
    });

    expect(visited).toEqual([PAGE]);
    expect(result.step).toBe('api');
    expect(result.endpoint).toBe(ENDPOINT);
    expect(result.jobs.map((j) => j.sourceId)).toEqual(['9001', '9002', '9003']);
    // Validators of the endpoint, since that is what the next run will request.
    expect(result.etag).toBe('"api-7"');
    expect(inputs).toEqual([]); // the LLM step was not reached
  });

  it('step 4: an API that only answers inside the browser gives jobs but no endpoint to save', async () => {
    const fake = fakeFetch({
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      [ENDPOINT]: { status: 401, body: 'token required' },
    });
    const { registry } = coreRegistry([]);
    const { browser } = fakeBrowser([
      { url: ENDPOINT, body: await readFixture('synthetic-jobs-api.json') },
    ]);
    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
    });
    expect(result.step).toBe('api');
    expect(result.endpoint).toBeUndefined();
    expect(result.jobs).toHaveLength(3);
    expect(result).toMatchObject({ etag: null, lastModified: null });
  });

  it('step 4: does not use an API that robots.txt puts off limits', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: 'User-agent: *\nDisallow: /api/\n' },
      [PAGE]: html(await readFixture('synthetic-careers-plain.html')),
      [ENDPOINT]: json(await readFixture('synthetic-jobs-api.json')),
    });
    const { registry } = coreRegistry([]);
    const { browser } = fakeBrowser([
      { url: ENDPOINT, body: await readFixture('synthetic-jobs-api.json') },
    ]);
    await expect(
      resolveCustomSource(PAGE, { fetcher: instantFetcher(fake), registry, browser }),
    ).rejects.toBeInstanceOf(CustomGiveUpError);
    expect(fake.pages()).not.toContain(ENDPOINT);
  });

  it('step 5: sends the page as markdown to the extractor, with its hash', async () => {
    const page = await readFixture('synthetic-careers-plain.html');
    const fake = fakeFetch({ [PAGE]: { ...html(page), headers: { etag: '"page-5"' } } });
    const { registry } = coreRegistry([]);
    const { extractor, inputs } = fakeExtractor([
      { title: 'Structures Engineer', applyUrl: '/careers/structures-engineer' },
      { title: 'Finance Lead', applyUrl: 'http://acme.test/careers/finance-lead' },
      { title: 'Mail us', applyUrl: 'mailto:jobs' }, // not a posting link: dropped
      { title: '  ', applyUrl: '/careers/blank' }, // no title: dropped
    ]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      extractor,
    });

    expect(result.step).toBe('llm');
    expect(result.jobs.map((j) => [j.title, j.applyUrl])).toEqual([
      ['Structures Engineer', 'https://acme.test/careers/structures-engineer'],
      ['Finance Lead', 'https://acme.test/careers/finance-lead'],
    ]);
    expect(result.etag).toBe('"page-5"');

    expect(inputs).toHaveLength(1);
    const input = inputs[0];
    expect(input?.url).toBe(PAGE);
    expect(input?.markdown).toContain('# Work with us');
    expect(input?.markdown).toContain(
      '[Structures Engineer](https://acme.test/careers/structures-engineer)',
    );
    // nav, script, style and footer never reach the model
    expect(input?.markdown).not.toMatch(
      /Products|dataLayer|tracking snippet|display: none|Copyright/,
    );
    expect(input?.pageHash).toBe(
      createHash('sha256')
        .update(input?.markdown ?? '')
        .digest('hex'),
    );
    expect(input?.markdown).toBe(pageToMarkdown(page, PAGE));
  });

  it('step 5: uses the browser-rendered HTML when there is one, and then stores no validators', async () => {
    const fake = fakeFetch({
      [PAGE]: {
        ...html('<html><body><div id="root"></div></body></html>'),
        headers: { etag: '"shell"' },
      },
    });
    const { registry } = coreRegistry([]);
    const { browser } = fakeBrowser(
      [],
      '<html><body><div id="root"><h1>Roles</h1><a href="/careers/pilot">Pilot</a></div></body></html>',
    );
    const { extractor, inputs } = fakeExtractor([{ title: 'Pilot', applyUrl: '/careers/pilot' }]);

    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
      extractor,
    });
    expect(inputs[0]?.markdown).toContain('[Pilot](https://acme.test/careers/pilot)');
    expect(result).toMatchObject({ step: 'llm', etag: null, lastModified: null });
  });

  it('step 5: a browser that cannot start does not stop the extractor from running', async () => {
    const fake = fakeFetch({ [PAGE]: html(await readFixture('synthetic-careers-plain.html')) });
    const { registry } = coreRegistry([]);
    const browser: BrowserCapture = {
      async capture() {
        throw new Error("Executable doesn't exist");
      },
    };
    const { extractor } = fakeExtractor([{ title: 'Finance Lead' }]);
    const result = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
      extractor,
    });
    expect(result.step).toBe('llm');
  });

  it('step 6: gives up with a readable reason when nothing works', async () => {
    const fake = fakeFetch({ [PAGE]: html(await readFixture('synthetic-careers-plain.html')) });
    const { registry } = coreRegistry([]);
    const { browser } = fakeBrowser([{ url: 'https://acme.test/config.json', body: '{"a":1}' }]);
    const { extractor } = fakeExtractor([]);

    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
      browser,
      extractor,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CustomGiveUpError);
    const giveUp = error as CustomGiveUpError;
    expect(giveUp.url).toBe(PAGE);
    expect(giveUp.reason).toBe(
      'no embedded ATS with open jobs; no JobPosting JSON-LD on the page; ' +
        'no job pages with JSON-LD in the sitemap; ' +
        'no JSON response in the browser looked like a list of jobs; ' +
        'LLM extraction found no jobs',
    );
  });

  it('step 6: says which steps were unavailable', async () => {
    const fake = fakeFetch({ [PAGE]: html(await readFixture('synthetic-careers-plain.html')) });
    const { registry } = coreRegistry([]);
    const error = await resolveCustomSource(PAGE, {
      fetcher: instantFetcher(fake),
      registry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomGiveUpError);
    expect((error as CustomGiveUpError).reason).toContain('browser capture not available');
    expect((error as CustomGiveUpError).reason).toContain('LLM extraction not available');
  });
});

describe('createCustomAdapter', () => {
  it("is the 'custom' provider", () => {
    const { registry } = coreRegistry([]);
    const adapter = createCustomAdapter({ fetcher: instantFetcher(fakeFetch({})), registry });
    expect(adapter).toMatchObject({ provider: 'custom', kind: 'custom', attribution: null });
    expect(adapter.detect).toBeUndefined();
  });

  it('requires a url', async () => {
    const { registry } = coreRegistry([]);
    const adapter = createCustomAdapter({ fetcher: instantFetcher(fakeFetch({})), registry });
    await expect(adapter.fetch({ slug: 'acme', url: null })).rejects.toThrow(/no url/);
  });

  it('returns the jobs and reports how they were found', async () => {
    const fake = fakeFetch({
      [PAGE]: {
        ...html(await readFixture('synthetic-careers-jsonld.html')),
        headers: { etag: '"v2"' },
      },
    });
    const { registry } = coreRegistry([]);
    const seen: { ref: unknown; resolution: CustomResolution }[] = [];
    const adapter = createCustomAdapter({
      fetcher: instantFetcher(fake),
      registry,
      validatorsFor: (ref) => (ref.url === PAGE ? { etag: '"v1"' } : undefined),
      onResolution: async (ref, resolution) => {
        seen.push({ ref, resolution });
      },
    });

    const ref = { slug: null, url: PAGE };
    const jobs = await adapter.fetch(ref);

    expect(jobs).toHaveLength(5);
    expect(fake.calls.at(-1)?.headers.get('if-none-match')).toBe('"v1"');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.ref).toBe(ref);
    expect(seen[0]?.resolution).toMatchObject({ step: 'jsonld', etag: '"v2"' });
    expect(seen[0]?.resolution.jobs).toBe(jobs);
  });

  it('returns null for a page that no longer exists, like every other adapter', async () => {
    const { registry } = coreRegistry([]);
    const calls: unknown[] = [];
    const adapter = createCustomAdapter({
      fetcher: instantFetcher(fakeFetch({})),
      registry,
      onResolution: async (ref) => {
        calls.push(ref);
      },
    });
    expect(await adapter.fetch({ slug: null, url: PAGE })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('lets SourceNotModified, CustomGiveUpError and CrawlStopError through to the worker', async () => {
    const { registry } = coreRegistry([]);
    const fake = fakeFetch({
      'https://same.test/careers': { status: 304 },
      'https://empty.test/careers': html('<h1>Nothing here</h1>'),
      'https://angry.test/careers': { status: 429 },
    });
    const adapter = createCustomAdapter({
      fetcher: instantFetcher(fake),
      registry,
      validators: { etag: '"x"' },
    });
    const fetchOf = (host: string) => adapter.fetch({ slug: null, url: `https://${host}/careers` });
    await expect(fetchOf('same.test')).rejects.toBeInstanceOf(SourceNotModified);
    await expect(fetchOf('empty.test')).rejects.toBeInstanceOf(CustomGiveUpError);
    await expect(fetchOf('angry.test')).rejects.toBeInstanceOf(CrawlStopError);
  });
});
