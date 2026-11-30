// Company discovery steps 2 and 3 (docs/GUIDE.md "Company discovery"): look for an ATS on the
// company's own pages, then guess the slug. Every hit is confirmed by calling the feed.
import type { DetectedSource, Registry } from '@branchroles/adapters';
import * as cheerio from 'cheerio';
import { CrawlStopError, UnsafeUrlError, assertPublicUrl } from './polite';
import type { DetectionDeps, DetectionResult, PoliteResponse } from './types';
import { bareHost } from './urls';

const MAX_PAGES = 5;
// Only these three answer a slug with one cheap call and no account-specific host.
const PROBE_PROVIDERS = ['greenhouse', 'lever', 'ashby'];
const MAX_PROBE_SLUGS = 6;

const CAREERS_PATH = /\/(careers?|jobs?|join(-us)?|work-with-us|open-positions|openings|hiring)\b/i;
const CAREERS_TEXT = /\b(careers?|jobs|join us|open positions|open roles|we.?re hiring)\b/i;
const LEGAL_SUFFIX =
  /\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|bv|sa|sas|plc|pvt|pty)\b\.?/gi;

/** Every adapter's detect() over a URL or HTML: all distinct hits, in registry order. */
export function detectAll(registry: Registry, urlOrHtml: string): DetectedSource[] {
  const hits: DetectedSource[] = [];
  for (const adapter of registry.all()) {
    if (adapter.kind === 'custom') continue;
    const hit = adapter.detect?.(urlOrHtml);
    if (hit) hits.push({ provider: adapter.provider, ...hit });
  }
  return hits;
}

function keyOf(source: DetectedSource): string {
  return `${source.provider}|${source.slug ?? ''}|${source.url ?? ''}`;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Links on a page that lead to the company's own careers page (same site, or careers./jobs.). */
export function careersLinks(html: string, pageUrl: string): string[] {
  const site = bareHost(new URL(pageUrl).hostname);
  const $ = cheerio.load(html);
  const out = new Set<string>();
  $('a[href]').each((_, el) => {
    let url: URL;
    try {
      url = new URL($(el).attr('href') ?? '', pageUrl);
    } catch {
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    url.hash = '';
    const host = bareHost(url.hostname);
    const careersSubdomain = host === `careers.${site}` || host === `jobs.${site}`;
    const sameSite = host === site;
    if (careersSubdomain || (sameSite && CAREERS_PATH.test(url.pathname))) {
      out.add(url.href);
    } else if (sameSite && url.pathname !== '/' && CAREERS_TEXT.test($(el).text())) {
      out.add(url.href);
    }
  });
  return [...out];
}

/** Slug guesses from the company name and domain: acme, acmehq, acme-inc, acmeinc. */
export function slugCandidates(companyName: string | undefined, hostname: string): string[] {
  const out: string[] = [];
  const add = (slug: string) => {
    if (slug.length >= 2 && !out.includes(slug)) out.push(slug);
  };

  const words = (companyName ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(LEGAL_SUFFIX, ' ')
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const label = bareHost(hostname).split('.')[0] ?? '';
  const joined = words.join('');
  const base = joined || label;

  add(joined);
  add(label);
  if (words.length > 1) add(words.join('-'));
  if (base) {
    add(`${base}hq`);
    add(`${base}-inc`);
    add(`${base}inc`);
  }
  return out.slice(0, MAX_PROBE_SLUGS);
}

function normaliseWebsite(website: string): URL | null {
  const trimmed = website.trim();
  if (!trimmed) return null;
  try {
    return assertPublicUrl(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return null;
  }
}

/** Two spellings of one page (trailing slash, fragment) are fetched once. */
function pageKey(url: string): string {
  return url.replace(/#.*$/, '').replace(/\/$/, '');
}

export async function detectSourceForWebsite(
  website: string,
  deps: DetectionDeps,
): Promise<DetectionResult> {
  const pagesChecked: string[] = [];
  const notes = new Set<string>();
  const done = (found: DetectionResult['found'], note?: string): DetectionResult => ({
    found,
    pagesChecked,
    note: note ?? (found ? null : [...notes].join('; ') || 'no supported ATS found'),
  });

  const home = normaliseWebsite(website);
  if (!home) return done(null, `"${website}" is not a public http(s) website`);

  const ruledOut = new Set<string>();
  /** Calls the feed: a list (even an empty one) confirms the slug, null (404) rules it out. */
  const confirm = async (source: DetectedSource, fromPage: boolean): Promise<number | null> => {
    const key = keyOf(source);
    if (ruledOut.has(key)) return null;
    const label = `${source.provider} "${source.slug ?? source.url ?? ''}"`;
    try {
      const jobs = await deps.registry
        .get(source.provider)
        ?.fetch({ slug: source.slug, url: source.url });
      if (jobs) return jobs.length;
      // Guessed slugs miss all the time; only a link the company itself published is worth a note.
      if (fromPage) notes.add(`${label}: linked from the site but its feed answers 404`);
    } catch (err) {
      notes.add(`${label}: ${describe(err)}`);
    }
    ruledOut.add(key);
    return null;
  };

  const queue = [home.href];
  const seen = new Set<string>();
  let first = true;

  while (queue.length > 0 && pagesChecked.length < MAX_PAGES) {
    const url = queue.shift();
    if (!url || seen.has(pageKey(url))) continue;
    seen.add(pageKey(url));
    pagesChecked.push(url);

    let page: PoliteResponse | null = null;
    try {
      page = await deps.fetcher.get(url);
    } catch (err) {
      if (err instanceof CrawlStopError) {
        return done(null, `stopped: ${err.host} answered ${err.status}; try again tomorrow`);
      }
      if (!(err instanceof UnsafeUrlError)) notes.add(`${url}: ${describe(err)}`);
    }
    if (page?.blockedByRobots) {
      notes.add(`${url}: disallowed by robots.txt`);
      page = null;
    }
    if (page && (page.status < 200 || page.status >= 300)) page = null;

    if (page) {
      seen.add(pageKey(page.url));
      // The final URL counts too: /careers often redirects straight to the ATS board.
      for (const hit of detectAll(deps.registry, `${page.url}\n${page.text}`)) {
        const jobCount = await confirm(hit, true);
        if (jobCount !== null) return done({ ...hit, jobCount, via: 'page' });
      }
    }

    if (first) {
      first = false;
      // The homepage may have moved us (apex to www, old domain to new): stay where it landed.
      const origin = page ? new URL(page.url).origin : home.origin;
      queue.push(`${origin}/`, `${origin}/careers`, `${origin}/jobs`);
      // One hop only: careers links from the first page, never links found on those pages.
      if (page) queue.push(...careersLinks(page.text, page.url));
    }
  }

  for (const slug of slugCandidates(deps.companyName, home.hostname)) {
    for (const provider of PROBE_PROVIDERS) {
      if (!deps.registry.get(provider)) continue;
      const source: DetectedSource = { provider, slug, url: null };
      const jobCount = await confirm(source, false);
      // An empty board under a guessed name proves nothing about this company.
      if (jobCount !== null && jobCount > 0) return done({ ...source, jobCount, via: 'probe' });
    }
  }

  return done(null);
}
