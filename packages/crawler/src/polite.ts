// The only way this package touches a company's website (docs/GUIDE.md "Behave like a guest").
// robots.txt, one request at a time per host at least two seconds apart, an identifying
// User-Agent, conditional requests, and a hard stop on 403/429. No retries, no cookies, no proxies.
import { defaultUserAgent } from '@branchroles/adapters';
import robotsParser from 'robots-parser';
import type { PoliteFetcher, PoliteGetOptions, PoliteResponse } from './types';

/** The site told us to go away (403) or slow down (429). Nothing more is sent to it this run. */
export class CrawlStopError extends Error {
  constructor(
    readonly status: number,
    readonly host: string,
  ) {
    super(`HTTP ${status} from ${host}: stopping all requests to this host for this run`);
    this.name = 'CrawlStopError';
  }
}

/** The URL is not something a crawler fed by a public form should ever request. */
export class UnsafeUrlError extends Error {
  constructor(
    readonly url: string,
    reason: string,
  ) {
    super(`Refusing to fetch ${url}: ${reason}`);
    this.name = 'UnsafeUrlError';
  }
}

export interface PoliteFetcherOptions {
  fetch?: typeof fetch;
  userAgent?: string;
  /** Minimum time between the starts of two requests to one host. Default 2000. */
  minDelayMs?: number;
  timeoutMs?: number;
  /** Injectable so tests run instantly and can assert the spacing. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Bodies are cut off here so a hostile URL cannot exhaust memory. Default 10 MB. */
  maxBytes?: number;
}

/** The product token robots.txt rules are matched against. */
export const ROBOTS_TOKEN = 'BranchRolesBot';

const MAX_REDIRECTS = 5;
// A site may ask for more than our two seconds with Crawl-delay; beyond this we would never finish.
const MAX_CRAWL_DELAY_MS = 30_000;
const ROBOTS_MAX_BYTES = 512 * 1024;

/** True for loopback, link-local and private-network hosts, and for names with no public suffix. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === '') return true;

  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    if (/^f[cd]/.test(host) || /^fe[89ab]/.test(host)) return true; // unique-local, link-local
    // IPv4-mapped (::ffff:7f00:1 is 127.0.0.1).
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mapped?.[1] && mapped[2]) {
      const high = parseInt(mapped[1], 16);
      const low = parseInt(mapped[2], 16);
      return isPrivateHost(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return false;
  }

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  if (host === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) {
    return true;
  }
  // A bare name like "intranet" only resolves inside someone's network.
  return !host.includes('.');
}

/** Parses and vets a URL: http/https only, never a private or loopback host. */
export function assertPublicUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeUrlError(String(input), 'not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(url.href, 'only http and https are fetched');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError(url.origin, 'URLs with credentials are not fetched');
  }
  if (isPrivateHost(url.hostname)) {
    throw new UnsafeUrlError(url.href, 'private, loopback and local hosts are not fetched');
  }
  return url;
}

interface RobotsRules {
  allows(url: string): boolean;
}

const ALLOW_ALL: RobotsRules = { allows: () => true };
const DISALLOW_ALL: RobotsRules = { allows: () => false };

async function readBody(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      await reader.cancel().catch(() => undefined);
      break;
    }
    total += value.byteLength;
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function discard(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

export function createPoliteFetcher(options: PoliteFetcherOptions = {}): PoliteFetcher {
  const userAgent = options.userAgent ?? defaultUserAgent();
  const minDelayMs = options.minDelayMs ?? 2_000;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // An overridden User-Agent still answers to rules written for our published token.
  const ownToken = /^[A-Za-z0-9_-]+/.exec(userAgent)?.[0];
  const robotsTokens = [...new Set([ROBOTS_TOKEN, ownToken ?? ROBOTS_TOKEN])];

  const stopped = new Map<string, number>();
  const queues = new Map<string, Promise<void>>();
  const lastStart = new Map<string, number>();
  const hostDelay = new Map<string, number>();
  const robots = new Map<string, Promise<RobotsRules>>();

  /** Runs tasks for one host strictly one after another, spaced by the host's delay. */
  function enqueue<T>(host: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(host) ?? Promise.resolve();
    const run = previous.then(async () => {
      const halted = stopped.get(host);
      if (halted !== undefined) throw new CrawlStopError(halted, host);
      const last = lastStart.get(host);
      if (last !== undefined) {
        const wait = last + (hostDelay.get(host) ?? minDelayMs) - now();
        if (wait > 0) await sleep(wait);
      }
      lastStart.set(host, now());
      return task();
    });
    queues.set(
      host,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  /** One request, no redirects followed. Throws CrawlStopError on 403/429 and remembers it. */
  function request(url: URL, headers: Record<string, string>): Promise<Response> {
    const host = url.hostname;
    return enqueue(host, async () => {
      // Looked up per call so a test's stubbed global fetch is honoured.
      const doFetch = options.fetch ?? globalThis.fetch;
      let res: Response;
      try {
        res = await doFetch(url.href, {
          method: 'GET',
          headers: { 'User-Agent': userAgent, ...headers },
          // Redirects are followed by hand so every hop gets the same checks as the first URL.
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(`Request to ${url.href} failed: ${String(err)}`, { cause: err });
      }
      if (res.status === 403 || res.status === 429) {
        await discard(res);
        stopped.set(host, res.status);
        throw new CrawlStopError(res.status, host);
      }
      return res;
    });
  }

  function redirectTarget(res: Response, from: URL): URL | null {
    if (![301, 302, 303, 307, 308].includes(res.status)) return null;
    const location = res.headers.get('location');
    if (!location) return null;
    let target: URL;
    try {
      target = new URL(location, from);
    } catch {
      throw new UnsafeUrlError(location, `invalid redirect from ${from.href}`);
    }
    return assertPublicUrl(target);
  }

  async function loadRobots(origin: string): Promise<RobotsRules> {
    let url = new URL('/robots.txt', origin);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await request(url, { Accept: 'text/plain, */*;q=0.5' });
      const next = redirectTarget(res, url);
      if (next) {
        await discard(res);
        url = next;
        continue;
      }
      if (res.status >= 500) {
        // The site is struggling or hiding its rules: assume we are not welcome this run.
        await discard(res);
        return DISALLOW_ALL;
      }
      if (res.status < 200 || res.status >= 300) {
        // No robots.txt (404 and friends) means no restrictions.
        await discard(res);
        return ALLOW_ALL;
      }
      const robot = robotsParser(url.href, await readBody(res, ROBOTS_MAX_BYTES));
      const host = new URL(origin).hostname;
      const crawlDelays = robotsTokens
        .map((token) => robot.getCrawlDelay(token))
        .filter((seconds): seconds is number => typeof seconds === 'number' && seconds > 0);
      if (crawlDelays.length > 0) {
        const asked = Math.max(...crawlDelays) * 1000;
        hostDelay.set(host, Math.min(Math.max(minDelayMs, asked), MAX_CRAWL_DELAY_MS));
      }
      // The rules were parsed for the URL they were served from, which may differ after a
      // redirect (http to https, apex to www), so match on path and query only.
      const base = url.origin;
      return {
        allows(target) {
          const t = new URL(target);
          const sameOrigin = `${base}${t.pathname}${t.search}`;
          return robotsTokens.every((token) => robot.isAllowed(sameOrigin, token) !== false);
        },
      };
    }
    return DISALLOW_ALL; // a redirect loop on robots.txt
  }

  function robotsFor(url: URL): Promise<RobotsRules> {
    let rules = robots.get(url.origin);
    if (!rules) {
      rules = loadRobots(url.origin);
      robots.set(url.origin, rules);
      // A network failure is not an answer: ask again on the next call.
      rules.catch(() => robots.delete(url.origin));
    }
    return rules;
  }

  function blocked(url: URL): PoliteResponse {
    return {
      status: 0,
      text: '',
      contentType: null,
      etag: null,
      lastModified: null,
      url: url.href,
      blockedByRobots: true,
    };
  }

  return {
    async get(input: string, getOptions: PoliteGetOptions = {}): Promise<PoliteResponse> {
      let url = assertPublicUrl(input);
      const headers: Record<string, string> = {
        Accept:
          'text/html,application/xhtml+xml,application/json;q=0.9,application/xml;q=0.9,*/*;q=0.8',
      };
      if (getOptions.etag) headers['If-None-Match'] = getOptions.etag;
      if (getOptions.lastModified) headers['If-Modified-Since'] = getOptions.lastModified;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const halted = stopped.get(url.hostname);
        if (halted !== undefined) throw new CrawlStopError(halted, url.hostname);
        if (!(await robotsFor(url)).allows(url.href)) return blocked(url);

        const res = await request(url, headers);
        const next = redirectTarget(res, url);
        if (next) {
          await discard(res);
          url = next;
          continue;
        }

        const notModified = res.status === 304;
        const text = notModified ? '' : await readBody(res, maxBytes);
        if (notModified) await discard(res);
        return {
          status: res.status,
          text,
          contentType: res.headers.get('content-type'),
          // A 304 may omit the validators; the ones we sent are still the current ones.
          etag: res.headers.get('etag') ?? (notModified ? (getOptions.etag ?? null) : null),
          lastModified:
            res.headers.get('last-modified') ??
            (notModified ? (getOptions.lastModified ?? null) : null),
          url: url.href,
          blockedByRobots: false,
        };
      }
      throw new Error(`Too many redirects starting at ${input}`);
    },
  };
}

/**
 * The shape the apply agent wants: a page or "may not be fetched" (status 0), never an exception
 * for robots blocks, a stopped host or a refused URL.
 */
export function asPageFetcher(fetcher: PoliteFetcher): {
  get(url: string): Promise<{ status: number; text: string }>;
} {
  return {
    async get(url) {
      try {
        const res = await fetcher.get(url);
        return { status: res.status, text: res.text };
      } catch (err) {
        if (err instanceof CrawlStopError || err instanceof UnsafeUrlError) {
          return { status: 0, text: '' };
        }
        throw err;
      }
    },
  };
}
