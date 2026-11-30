import { describe, expect, it } from 'vitest';
import {
  asPageFetcher,
  CrawlStopError,
  createPoliteFetcher,
  isPrivateHost,
  UnsafeUrlError,
} from '../src/index';
import { fakeFetch, html, instantFetcher, type FakeReply } from './helpers';

const ROBOTS = [
  'User-agent: *',
  'Disallow: /private/',
  '',
  'User-agent: BranchRolesBot',
  'Disallow: /careers/internal/',
  '',
].join('\n');

/** A clock that only moves when the fetcher sleeps. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe('robots.txt', () => {
  it('does not request a URL our user agent is disallowed from', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: ROBOTS },
      'https://acme.test/careers/internal/list': html('secret'),
      'https://acme.test/careers': html('<h1>Careers</h1>'),
    });
    const fetcher = instantFetcher(fake);

    const blocked = await fetcher.get('https://acme.test/careers/internal/list');
    expect(blocked).toMatchObject({ status: 0, text: '', blockedByRobots: true });
    expect(fake.pages()).toEqual([]);

    const allowed = await fetcher.get('https://acme.test/careers');
    expect(allowed).toMatchObject({ status: 200, blockedByRobots: false });
    expect(allowed.text).toContain('Careers');
  });

  it('fetches robots.txt once per origin', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: ROBOTS },
      'https://acme.test/a': html('a'),
      'https://acme.test/b': html('b'),
    });
    const fetcher = instantFetcher(fake);
    await fetcher.get('https://acme.test/a');
    await fetcher.get('https://acme.test/b');
    expect(fake.calls.map((c) => c.url)).toEqual([
      'https://acme.test/robots.txt',
      'https://acme.test/a',
      'https://acme.test/b',
    ]);
  });

  it('treats a missing robots.txt (404) as allowed', async () => {
    const fake = fakeFetch({ 'https://acme.test/jobs': html('jobs') });
    const res = await instantFetcher(fake).get('https://acme.test/jobs');
    expect(res.status).toBe(200);
    expect(res.blockedByRobots).toBe(false);
  });

  it('treats a robots.txt that 5xxs as disallowing the whole site for this run', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { status: 503 },
      'https://acme.test/jobs': html('jobs'),
    });
    const fetcher = instantFetcher(fake);
    expect((await fetcher.get('https://acme.test/jobs')).blockedByRobots).toBe(true);
    expect((await fetcher.get('https://acme.test/')).blockedByRobots).toBe(true);
    expect(fake.calls.map((c) => c.url)).toEqual(['https://acme.test/robots.txt']);
  });

  it('obeys rules written for our token even when the User-Agent is overridden', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: ROBOTS },
      'https://acme.test/careers/internal/x': html('x'),
    });
    const fetcher = instantFetcher(fake, { userAgent: 'SomeOtherBot/2.0 (+https://example.test)' });
    expect((await fetcher.get('https://acme.test/careers/internal/x')).blockedByRobots).toBe(true);
  });

  it('waits as long as Crawl-delay asks when that is more than our minimum', async () => {
    const clock = fakeClock();
    const starts: number[] = [];
    const page = () => {
      starts.push(clock.now());
      return html('ok');
    };
    const fake = fakeFetch({
      'https://slow.test/robots.txt': { body: 'User-agent: *\nCrawl-delay: 7\n' },
      'https://slow.test/a': page,
      'https://slow.test/b': page,
    });
    const fetcher = createPoliteFetcher({ fetch: fake.fetch, ...clock });
    await fetcher.get('https://slow.test/a');
    await fetcher.get('https://slow.test/b');
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBe(7000);
  });
});

describe('spacing', () => {
  it('starts consecutive requests to one host at least 2000 ms apart', async () => {
    const clock = fakeClock();
    const starts: number[] = [];
    const page = () => {
      starts.push(clock.now());
      return html('ok');
    };
    const fake = fakeFetch({
      'https://acme.test/robots.txt': page,
      'https://acme.test/a': page,
      'https://acme.test/b': page,
      'https://acme.test/c': page,
    });
    const fetcher = createPoliteFetcher({ fetch: fake.fetch, ...clock });

    // Fired together: the per-host queue must still serialise them.
    await Promise.all(['a', 'b', 'c'].map((p) => fetcher.get(`https://acme.test/${p}`)));

    expect(starts).toHaveLength(4); // robots.txt counts as a request to the host
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(2000);
    }
  });

  it('never has two requests to one host in flight at once', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const slow = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return html('ok');
    };
    const fake = fakeFetch({ 'https://acme.test/a': slow, 'https://acme.test/b': slow });
    const fetcher = instantFetcher(fake);
    await Promise.all([fetcher.get('https://acme.test/a'), fetcher.get('https://acme.test/b')]);
    expect(maxInFlight).toBe(1);
  });

  it('spaces each host on its own clock', async () => {
    const clock = fakeClock();
    const starts = new Map<string, number>();
    const page = (call: { url: string }) => {
      starts.set(call.url, clock.now());
      return html('ok');
    };
    const fake = fakeFetch({
      'https://one.test/a': page,
      'https://one.test/b': page,
      'https://two.test/robots.txt': page,
      'https://two.test/a': page,
    });
    const fetcher = createPoliteFetcher({ fetch: fake.fetch, ...clock });
    await fetcher.get('https://one.test/a');
    await fetcher.get('https://one.test/b');
    const before = clock.now();
    await fetcher.get('https://two.test/a');

    expect((starts.get('https://one.test/b') ?? 0) - (starts.get('https://one.test/a') ?? 0)).toBe(
      2000,
    );
    // The first request to two.test goes out at once: it does not queue behind one.test.
    expect(starts.get('https://two.test/robots.txt')).toBe(before);
    expect(starts.get('https://two.test/a')).toBe(before + 2000);
  });

  it('does not make one host wait for another', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = fakeFetch({
      'https://slow.test/page': async () => {
        await held;
        return html('slow');
      },
      'https://fast.test/page': html('fast'),
    });
    // Real sleeps would hide a global queue behind the clock, so the delay is real but tiny.
    const fetcher = createPoliteFetcher({ fetch: fake.fetch, minDelayMs: 1 });

    const slow = fetcher.get('https://slow.test/page');
    const fast = await fetcher.get('https://fast.test/page');
    expect(fast.text).toBe('fast'); // finished while slow.test is still pending

    release?.();
    expect((await slow).text).toBe('slow');
  });
});

describe('requests', () => {
  it('identifies itself with the bot User-Agent', async () => {
    const fake = fakeFetch({ 'https://acme.test/': html('home') });
    await instantFetcher(fake).get('https://acme.test/');
    for (const call of fake.calls) {
      expect(call.headers.get('user-agent')).toMatch(
        /^BranchRolesBot\/1\.0 \(\+https?:\/\/.+\/bot; /,
      );
    }
  });

  it('sends the validators and reports a 304 with empty text', async () => {
    const fake = fakeFetch({
      'https://acme.test/careers': (call): FakeReply =>
        call.headers.get('if-none-match') === '"v1"'
          ? { status: 304, headers: { etag: '"v1"' } }
          : {
              ...html('<h1>Careers</h1>'),
              headers: { etag: '"v1"', 'last-modified': 'Mon, 02 Nov 2026 10:00:00 GMT' },
            },
    });
    const fetcher = instantFetcher(fake);

    const first = await fetcher.get('https://acme.test/careers');
    expect(first).toMatchObject({
      status: 200,
      etag: '"v1"',
      lastModified: 'Mon, 02 Nov 2026 10:00:00 GMT',
    });

    const second = await fetcher.get('https://acme.test/careers', {
      etag: first.etag,
      lastModified: first.lastModified,
    });
    const sent = fake.calls.at(-1)?.headers;
    expect(sent?.get('if-none-match')).toBe('"v1"');
    expect(sent?.get('if-modified-since')).toBe('Mon, 02 Nov 2026 10:00:00 GMT');
    expect(second).toMatchObject({
      status: 304,
      text: '',
      etag: '"v1"',
      lastModified: 'Mon, 02 Nov 2026 10:00:00 GMT',
    });
  });

  it('sends no conditional headers when there are no validators', async () => {
    const fake = fakeFetch({ 'https://acme.test/': html('home') });
    await instantFetcher(fake).get('https://acme.test/', { etag: null, lastModified: null });
    const sent = fake.calls.at(-1)?.headers;
    expect(sent?.has('if-none-match')).toBe(false);
    expect(sent?.has('if-modified-since')).toBe(false);
  });

  it('follows a redirect and reports the final URL', async () => {
    const fake = fakeFetch({
      'https://acme.test/careers': {
        status: 301,
        headers: { location: 'https://www.acme.test/careers/' },
      },
      'https://www.acme.test/careers/': html('<h1>Careers</h1>'),
    });
    const res = await instantFetcher(fake).get('https://acme.test/careers');
    expect(res.url).toBe('https://www.acme.test/careers/');
    expect(res.text).toContain('Careers');
    // The new host's robots.txt was consulted before the page.
    expect(fake.calls.map((c) => c.url)).toContain('https://www.acme.test/robots.txt');
  });

  it('applies robots.txt of the redirect target', async () => {
    const fake = fakeFetch({
      'https://acme.test/careers': {
        status: 302,
        headers: { location: 'https://jobs.acme.test/all' },
      },
      'https://jobs.acme.test/robots.txt': { body: 'User-agent: *\nDisallow: /\n' },
      'https://jobs.acme.test/all': html('jobs'),
    });
    const res = await instantFetcher(fake).get('https://acme.test/careers');
    expect(res.blockedByRobots).toBe(true);
    expect(fake.calls.map((c) => c.url)).not.toContain('https://jobs.acme.test/all');
  });
});

describe('stop on 403 and 429', () => {
  it.each([403, 429])('throws CrawlStopError on %i and stops the host', async (status) => {
    const fake = fakeFetch({
      'https://acme.test/careers': { status, body: 'go away' },
      'https://acme.test/jobs': html('jobs'),
      'https://other.test/jobs': html('other'),
    });
    const fetcher = instantFetcher(fake);

    const error = await fetcher.get('https://acme.test/careers').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CrawlStopError);
    expect(error).toMatchObject({ status, host: 'acme.test' });

    // No retry, and no further request to that host for the life of the fetcher.
    const before = fake.calls.length;
    await expect(fetcher.get('https://acme.test/jobs')).rejects.toBeInstanceOf(CrawlStopError);
    await expect(fetcher.get('https://acme.test/careers')).rejects.toBeInstanceOf(CrawlStopError);
    expect(fake.calls.length).toBe(before);
    expect(fake.calls.filter((c) => c.url === 'https://acme.test/careers')).toHaveLength(1);

    // Other hosts are unaffected.
    expect((await fetcher.get('https://other.test/jobs')).status).toBe(200);
  });

  it('stops requests that were already queued behind the refused one', async () => {
    const fake = fakeFetch({
      'https://acme.test/a': { status: 429 },
      'https://acme.test/b': html('b'),
    });
    const fetcher = instantFetcher(fake);
    const results = await Promise.allSettled([
      fetcher.get('https://acme.test/a'),
      fetcher.get('https://acme.test/b'),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(fake.pages()).toEqual(['https://acme.test/a']);
  });

  it('stops when robots.txt itself is refused', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { status: 403 },
      'https://acme.test/jobs': html('jobs'),
    });
    await expect(instantFetcher(fake).get('https://acme.test/jobs')).rejects.toBeInstanceOf(
      CrawlStopError,
    );
    expect(fake.pages()).toEqual([]);
  });
});

describe('unsafe URLs', () => {
  it.each([
    'http://localhost/admin',
    'http://127.0.0.1:8080/',
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://172.16.0.1/',
    'http://[::1]/',
    'http://2130706433/', // 127.0.0.1 written as one number
    'http://intranet/',
    'ftp://acme.test/file',
    'file:///etc/passwd',
    'not a url',
  ])('refuses %s without making a request', async (url) => {
    const fake = fakeFetch({});
    await expect(instantFetcher(fake).get(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(fake.calls).toEqual([]);
  });

  it('refuses a redirect into a private network', async () => {
    const fake = fakeFetch({
      'https://acme.test/careers': {
        status: 302,
        headers: { location: 'http://169.254.169.254/' },
      },
    });
    await expect(instantFetcher(fake).get('https://acme.test/careers')).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
    expect(fake.calls.map((c) => c.url)).not.toContain('http://169.254.169.254/');
  });

  it('knows public hosts from private ones', () => {
    expect(isPrivateHost('acme.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('172.32.0.1')).toBe(false);
    expect(isPrivateHost('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateHost('printer.local')).toBe(true);
  });
});

describe('asPageFetcher', () => {
  it('returns the page status and text', async () => {
    const fake = fakeFetch({ 'https://acme.test/about': html('About us') });
    const pages = asPageFetcher(instantFetcher(fake));
    expect(await pages.get('https://acme.test/about')).toEqual({ status: 200, text: 'About us' });
  });

  it('resolves with status 0 instead of throwing for robots, stops and refused URLs', async () => {
    const fake = fakeFetch({
      'https://acme.test/robots.txt': { body: 'User-agent: *\nDisallow: /team\n' },
      'https://acme.test/team': html('team'),
      'https://blocked.test/': { status: 403 },
    });
    const pages = asPageFetcher(instantFetcher(fake));
    const nothing = { status: 0, text: '' };
    expect(await pages.get('https://acme.test/team')).toEqual(nothing);
    expect(await pages.get('https://blocked.test/')).toEqual(nothing);
    expect(await pages.get('https://blocked.test/again')).toEqual(nothing);
    expect(await pages.get('http://localhost:3000/')).toEqual(nothing);
  });
});
