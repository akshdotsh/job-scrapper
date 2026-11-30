import { describe, expect, it } from 'vitest';
import { detectSourceForWebsite, slugCandidates } from '../src/index';
import {
  ASHBY,
  coreRegistry,
  fakeFetch,
  GREENHOUSE,
  html,
  instantFetcher,
  LEVER,
  readFixture,
} from './helpers';

const HOME = html(
  '<html><body><h1>Acme Rockets</h1><a href="/about">About</a> <a href="/blog">Blog</a></body></html>',
);
const PLAIN = html('<html><body><h1>Careers</h1><p>Nothing embedded here.</p></body></html>');

describe('detectSourceForWebsite: pages', () => {
  it('finds a Greenhouse board embedded on /careers by iframe and confirms it with the feed', async () => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      'https://acme.test/careers': html(
        await readFixture('synthetic-careers-greenhouse-iframe.html'),
      ),
    });
    const { registry, http } = coreRegistry([
      { url: GREENHOUSE('acmerockets'), fixture: 'greenhouse-figma.json' },
    ]);

    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });

    expect(result.found).toEqual({
      provider: 'greenhouse',
      slug: 'acmerockets',
      url: null,
      jobCount: 4,
      via: 'page',
    });
    expect(result.note).toBeNull();
    expect(result.pagesChecked).toEqual(['https://acme.test/', 'https://acme.test/careers']);
    // Stopped at the first confirmed hit: /jobs was never requested, nothing was probed.
    expect(fake.pages()).toEqual(['https://acme.test/', 'https://acme.test/careers']);
    expect(http.calls.map((c) => c.url)).toEqual([GREENHOUSE('acmerockets')]);
  });

  it('finds a Lever board from a plain link on /jobs', async () => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      'https://acme.test/jobs': html(await readFixture('synthetic-careers-lever-link.html')),
    });
    const { registry } = coreRegistry([
      { url: LEVER('acmerockets'), fixture: 'lever-spotify.json' },
    ]);

    const result = await detectSourceForWebsite('acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });

    expect(result.found).toMatchObject({
      provider: 'lever',
      slug: 'acmerockets',
      jobCount: 7,
      via: 'page',
    });
    expect(result.pagesChecked).toEqual([
      'https://acme.test/',
      'https://acme.test/careers',
      'https://acme.test/jobs',
    ]);
  });

  it('follows one hop from the homepage to a careers subdomain and reads an embed script', async () => {
    const fake = fakeFetch({
      'https://acme.test/': html(
        '<a href="/pricing">Pricing</a> <a href="https://careers.acme.test/">Careers</a> <a href="https://elsewhere.test/jobs">Partner jobs</a>',
      ),
      'https://careers.acme.test/': html(await readFixture('synthetic-careers-ashby-script.html')),
    });
    const { registry } = coreRegistry([{ url: ASHBY('acmerockets'), fixture: 'ashby-ramp.json' }]);

    const result = await detectSourceForWebsite('https://acme.test/', {
      fetcher: instantFetcher(fake),
      registry,
    });

    expect(result.found).toMatchObject({
      provider: 'ashby',
      slug: 'acmerockets',
      jobCount: 2,
      via: 'page',
    });
    expect(result.pagesChecked).toEqual([
      'https://acme.test/',
      'https://acme.test/careers',
      'https://acme.test/jobs',
      'https://careers.acme.test/',
    ]);
    expect(fake.pages()).not.toContain('https://elsewhere.test/jobs');
  });

  it('detects the ATS from the URL a careers page redirects to', async () => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      'https://acme.test/careers': {
        status: 302,
        headers: { location: 'https://jobs.lever.co/acmerockets' },
      },
      'https://jobs.lever.co/acmerockets': html('<h1>Acme Rockets jobs</h1>'),
    });
    const { registry } = coreRegistry([
      { url: LEVER('acmerockets'), fixture: 'lever-spotify.json' },
    ]);
    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.found).toMatchObject({ provider: 'lever', slug: 'acmerockets', via: 'page' });
  });

  it('rejects a slug whose feed answers 404 and keeps looking', async () => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      // Points at a Greenhouse board that no longer exists.
      'https://acme.test/careers': html(
        await readFixture('synthetic-careers-greenhouse-iframe.html'),
      ),
      'https://acme.test/jobs': html(await readFixture('synthetic-careers-lever-link.html')),
    });
    const { registry } = coreRegistry([
      { url: LEVER('acmerockets'), fixture: 'lever-spotify.json' },
    ]);

    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.found).toMatchObject({ provider: 'lever', slug: 'acmerockets', via: 'page' });
  });

  it('reports nothing when the only hit cannot be confirmed', async () => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      'https://acme.test/careers': html(
        await readFixture('synthetic-careers-greenhouse-iframe.html'),
      ),
    });
    const { registry, http } = coreRegistry([]);

    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.found).toBeNull();
    expect(result.note).toContain('greenhouse "acmerockets"');
    expect(result.note).toContain('404');
    // The rejected slug is not asked for again during probing.
    expect(http.calls.filter((c) => c.url === GREENHOUSE('acmerockets'))).toHaveLength(1);
  });

  it('checks at most five pages', async () => {
    const links = ['/careers/engineering', '/careers/design', '/join-us', '/about/jobs', '/hiring']
      .map((href) => `<a href="${href}">Careers</a>`)
      .join(' ');
    const fake = fakeFetch({ 'https://acme.test/': html(links) });
    const { registry } = coreRegistry([]);
    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.pagesChecked).toHaveLength(5);
    expect(fake.pages()).toHaveLength(5);
    expect(result.pagesChecked.slice(0, 3)).toEqual([
      'https://acme.test/',
      'https://acme.test/careers',
      'https://acme.test/jobs',
    ]);
  });

  it('skips a page robots.txt disallows and says so', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: 'User-agent: *\nDisallow: /careers\n' },
      'https://acme.test/': HOME,
      'https://acme.test/careers': html(
        await readFixture('synthetic-careers-greenhouse-iframe.html'),
      ),
    });
    const { registry } = coreRegistry([
      { url: GREENHOUSE('acmerockets'), fixture: 'greenhouse-figma.json' },
    ]);
    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
      companyName: 'Zzyzx Holdings',
    });
    expect(result.found).toBeNull();
    expect(result.note).toContain('https://acme.test/careers: disallowed by robots.txt');
    expect(fake.pages()).not.toContain('https://acme.test/careers');
  });
});

describe('detectSourceForWebsite: slug probing', () => {
  it('builds slug guesses from the company name and the domain', () => {
    expect(slugCandidates('Acme Rockets, Inc.', 'www.acme.test')).toEqual([
      'acmerockets',
      'acme',
      'acme-rockets',
      'acmerocketshq',
      'acmerockets-inc',
      'acmerocketsinc',
    ]);
    expect(slugCandidates('Acme', 'acme.io')).toEqual(['acme', 'acmehq', 'acme-inc', 'acmeinc']);
    expect(slugCandidates(undefined, 'getacme.com')).toEqual([
      'getacme',
      'getacmehq',
      'getacme-inc',
      'getacmeinc',
    ]);
  });

  it('falls back to probing Greenhouse, Lever and Ashby when no page has a hit', async () => {
    const fake = fakeFetch({ 'https://acme.test/': HOME, 'https://acme.test/careers': PLAIN });
    const { registry, http } = coreRegistry([
      // A board that exists under the first guess but is empty proves nothing.
      { url: GREENHOUSE('acmerockets'), body: '{"jobs":[]}' },
      { url: ASHBY('acme-rockets'), fixture: 'ashby-ramp.json' },
    ]);

    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
      companyName: 'Acme Rockets',
    });

    expect(result.found).toEqual({
      provider: 'ashby',
      slug: 'acme-rockets',
      url: null,
      jobCount: 2,
      via: 'probe',
    });
    expect(result.note).toBeNull();
    const probed = http.calls.map((c) => c.url);
    expect(probed).toContain(GREENHOUSE('acmerockets'));
    expect(probed).toContain(LEVER('acme'));
    expect(probed.at(-1)).toBe(ASHBY('acme-rockets'));
    // Only the three cheap feeds are probed.
    expect(probed.every((u) => /greenhouse\.io|lever\.co|ashbyhq\.com/.test(u))).toBe(true);
  });

  it('returns found: null with a note when nothing is found anywhere', async () => {
    const fake = fakeFetch({ 'https://acme.test/': HOME, 'https://acme.test/jobs': PLAIN });
    const { registry, http } = coreRegistry([]);
    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
      companyName: 'Acme Rockets',
    });
    expect(result).toEqual({
      found: null,
      pagesChecked: ['https://acme.test/', 'https://acme.test/careers', 'https://acme.test/jobs'],
      note: 'no supported ATS found',
    });
    expect(http.calls.length).toBeGreaterThan(0); // probing did run
  });

  it('survives a feed that errors while probing', async () => {
    const fake = fakeFetch({ 'https://acme.test/': HOME });
    const { registry } = coreRegistry([
      { url: GREENHOUSE('acme'), status: 403, body: 'forbidden' },
      { url: LEVER('acme'), fixture: 'lever-spotify.json' },
    ]);
    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.found).toMatchObject({ provider: 'lever', slug: 'acme', via: 'probe' });
  });
});

describe('detectSourceForWebsite: stopping', () => {
  it.each([403, 429])('ends detection with a note when the site answers %i', async (status) => {
    const fake = fakeFetch({
      'https://acme.test/': HOME,
      'https://acme.test/careers': { status },
      'https://acme.test/jobs': html(await readFixture('synthetic-careers-lever-link.html')),
    });
    const { registry, http } = coreRegistry([
      { url: LEVER('acmerockets'), fixture: 'lever-spotify.json' },
      { url: GREENHOUSE('acme'), fixture: 'greenhouse-figma.json' },
    ]);

    const result = await detectSourceForWebsite('https://acme.test', {
      fetcher: instantFetcher(fake),
      registry,
    });

    expect(result.found).toBeNull();
    expect(result.note).toMatch(new RegExp(`stopped: acme\\.test answered ${status}`));
    expect(fake.pages()).toEqual(['https://acme.test/', 'https://acme.test/careers']);
    expect(http.calls).toEqual([]); // no probing after a stop
  });

  it.each([
    '',
    'not a website',
    'http://localhost:3000',
    'http://192.168.0.10/careers',
    'ftp://acme.test',
  ])('does not fetch anything for %j', async (website) => {
    const fake = fakeFetch({});
    const { registry, http } = coreRegistry([]);
    const result = await detectSourceForWebsite(website, {
      fetcher: instantFetcher(fake),
      registry,
    });
    expect(result.found).toBeNull();
    expect(result.note).toContain('not a public http(s) website');
    expect(fake.calls).toEqual([]);
    expect(http.calls).toEqual([]);
  });

  it('never throws when the site is unreachable', async () => {
    const fetcher = instantFetcher({
      fetch: (async () => {
        throw new TypeError('getaddrinfo ENOTFOUND acme.test');
      }) as typeof fetch,
      calls: [],
      pages: () => [],
    });
    const { registry } = coreRegistry([]);
    const result = await detectSourceForWebsite('https://acme.test', { fetcher, registry });
    expect(result.found).toBeNull();
    expect(result.note).toContain('ENOTFOUND');
  });
});
