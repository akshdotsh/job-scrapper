// Provider 'custom': the ladder from docs/GUIDE.md "Scraping custom careers pages". Work down it
// and stop at the first step that returns jobs; each step costs more than the one above it.
import {
  HttpError,
  type DetectedSource,
  type RawJob,
  type Registry,
  type SourceAdapter,
  type SourceRef,
} from '@branchroles/adapters';
import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import { detectAll } from './detect';
import { findJobsInJson } from './json-jobs';
import { extractJsonLdJobs } from './jsonld';
import { CrawlStopError, UnsafeUrlError } from './polite';
import { isJobUrl, parseSitemap } from './sitemap';
import type {
  BrowserCapture,
  CustomResolution,
  PageExtractor,
  PoliteFetcher,
  PoliteGetOptions,
  PoliteResponse,
} from './types';
import { absoluteHttps, bareHost, sha256 } from './urls';

/** The page answered 304 to our validators: nothing changed, keep what is stored. */
export class SourceNotModified extends Error {
  constructor(readonly url: string) {
    super(`${url} has not changed since the last fetch`);
    this.name = 'SourceNotModified';
  }
}

/** Step 6: no rung of the ladder produced jobs. The worker marks the source dead with `reason`. */
export class CustomGiveUpError extends Error {
  constructor(
    readonly url: string,
    readonly reason: string,
  ) {
    super(`Giving up on ${url}: ${reason}`);
    this.name = 'CustomGiveUpError';
  }
}

export interface CustomSourceDeps {
  fetcher: PoliteFetcher;
  registry: Registry;
  browser?: BrowserCapture;
  extractor?: PageExtractor;
  validators?: PoliteGetOptions;
}

export interface CustomAdapterDeps extends CustomSourceDeps {
  onResolution?: (ref: SourceRef, resolution: CustomResolution) => Promise<void>;
  validatorsFor?: (ref: SourceRef) => PoliteGetOptions | undefined;
}

const MAX_JOB_PAGES = 50;
const MAX_CHILD_SITEMAPS = 3;
// If the first few job pages carry no JobPosting, the rest will not either: stop asking.
const MAX_LEADING_MISSES = 5;
const JOBISH = /job|career|position|opening|vacanc|posting|recruit|hiring/i;
const NO_VALIDATORS = { etag: null, lastModified: null };

/** Absolute https apply links, a title, and one entry per sourceId. */
function finalize(jobs: RawJob[], baseUrl: string): RawJob[] {
  const seen = new Set<string>();
  const out: RawJob[] = [];
  for (const job of jobs) {
    const applyUrl = absoluteHttps(job.applyUrl, baseUrl);
    const title = typeof job.title === 'string' ? job.title.trim() : '';
    if (!applyUrl || !title || !job.sourceId || seen.has(job.sourceId)) continue;
    seen.add(job.sourceId);
    out.push({ ...job, title, applyUrl });
  }
  return out;
}

function parseJsonBody(page: Pick<PoliteResponse, 'text' | 'contentType'>): unknown {
  const body = page.text.trim();
  const declared = /json/i.test(page.contentType ?? '');
  if (!declared && !/^[[{]/.test(body)) return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** A page for a ladder step, or null when it cannot be had. Only a stop order propagates. */
async function tryGet(fetcher: PoliteFetcher, url: string): Promise<PoliteResponse | null> {
  try {
    const res = await fetcher.get(url);
    return res.blockedByRobots ? null : res;
  } catch (err) {
    if (err instanceof CrawlStopError) throw err;
    return null;
  }
}

const ok = (res: PoliteResponse | null): res is PoliteResponse =>
  res !== null && res.status >= 200 && res.status < 300;

/** Step 3: /sitemap.xml (one level of index), then JSON-LD on each job-like URL. */
async function sitemapStep(pageUrl: string, fetcher: PoliteFetcher): Promise<RawJob[]> {
  const origin = new URL(pageUrl).origin;
  const site = bareHost(new URL(pageUrl).hostname);
  const root = await tryGet(fetcher, `${origin}/sitemap.xml`);
  if (!ok(root)) return [];

  const parsed = parseSitemap(root.text);
  const urls = new Set(parsed.urls.filter(isJobUrl));
  const children = [...parsed.sitemaps]
    .sort((a, b) => Number(JOBISH.test(b)) - Number(JOBISH.test(a)))
    .slice(0, MAX_CHILD_SITEMAPS);
  for (const child of children) {
    if (urls.size >= MAX_JOB_PAGES) break;
    const res = await tryGet(fetcher, child);
    if (ok(res)) for (const url of parseSitemap(res.text).urls.filter(isJobUrl)) urls.add(url);
  }

  const targets = [...urls]
    .filter((url) => {
      const host = bareHost(new URL(url).hostname);
      return host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`);
    })
    .slice(0, MAX_JOB_PAGES);

  const jobs: RawJob[] = [];
  let misses = 0;
  let failed: string | null = null;
  for (const url of targets) {
    let res: PoliteResponse | null = null;
    try {
      res = await fetcher.get(url);
    } catch (err) {
      if (err instanceof CrawlStopError) throw err;
      failed ??= url;
    }
    if (res && res.status >= 500) failed ??= url;
    const found =
      res && ok(res) ? extractJsonLdJobs(res.text, res.url, { pageIsPosting: true }) : [];
    if (found.length === 0) {
      if (jobs.length === 0 && ++misses >= MAX_LEADING_MISSES) break;
      continue;
    }
    jobs.push(...found);
  }
  // A partial list would make the missing jobs look closed. Fail the run instead.
  if (jobs.length > 0 && failed) {
    throw new Error(`Sitemap crawl of ${origin} is incomplete: could not fetch ${failed}`);
  }
  return finalize(jobs, pageUrl);
}

/** True when a JSON list found in the browser is plausibly jobs and not posts or products. */
function looksLikeJobList(jobs: RawJob[], endpoint: string): boolean {
  if (JOBISH.test(endpoint)) return true;
  const withSignal = jobs.filter(
    (job) =>
      job.locationText !== '' ||
      job.department !== null ||
      job.employmentType !== null ||
      JOBISH.test(job.applyUrl),
  );
  return withSignal.length * 2 >= jobs.length;
}

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' });

/** The readable part of a page as markdown, links made absolute, for the LLM step. */
export function pageToMarkdown(html: string, pageUrl: string): string {
  const $ = cheerio.load(html);
  $('script, style, noscript, nav, footer, svg, iframe, template').remove();
  $('a[href]').each((_, el) => {
    try {
      $(el).attr('href', new URL($(el).attr('href') ?? '', pageUrl).href);
    } catch {
      // leave an unparseable link as it is
    }
  });
  const body = $('body').html() ?? $.root().html() ?? '';
  return turndown
    .turndown(body)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function resolveCustomSource(
  url: string,
  deps: CustomSourceDeps,
): Promise<CustomResolution> {
  const { fetcher, registry } = deps;
  const page = await fetcher.get(url, deps.validators);
  if (page.blockedByRobots) {
    throw new CustomGiveUpError(url, 'robots.txt does not allow fetching this page');
  }
  if (page.status === 304) throw new SourceNotModified(url);
  if (page.status < 200 || page.status >= 300) throw new HttpError(page.status, url);

  const pageValidators = { etag: page.etag, lastModified: page.lastModified };

  // Step 0: the saved URL is a JSON endpoint found on an earlier run (or entered by hand).
  const json = parseJsonBody(page);
  if (json !== undefined) {
    const jobs = finalize(findJobsInJson(json, page.url) ?? [], page.url);
    if (jobs.length > 0) return { step: 'api', jobs, endpoint: url, ...pageValidators };
    // Not "zero jobs": the shape is unrecognised, and nothing else on the ladder reads JSON.
    throw new CustomGiveUpError(
      url,
      'the JSON at this URL does not contain a recognisable list of jobs',
    );
  }

  const html = page.text;
  const tried: string[] = [];

  // Step 1: an ATS embedded by iframe, script or link. The page did not supply these jobs, so
  // its validators are not returned: a 304 next time would hide changes in the feed.
  let emptyAts: DetectedSource | null = null;
  let atsError: unknown = null;
  for (const hit of detectAll(registry, `${page.url}\n${html}`)) {
    try {
      const jobs = await registry.get(hit.provider)?.fetch({ slug: hit.slug, url: hit.url });
      if (!jobs) continue; // 404: a link to a board that does not exist
      const usable = finalize(jobs, page.url);
      if (usable.length > 0) return { step: 'ats', jobs: usable, ats: hit, ...NO_VALIDATORS };
      emptyAts ??= hit;
    } catch (err) {
      if (err instanceof CrawlStopError) throw err;
      atsError ??= err;
    }
  }
  tried.push('no embedded ATS with open jobs');

  // Step 2: JobPosting JSON-LD on the page itself.
  const onPage = finalize(extractJsonLdJobs(html, page.url), page.url);
  if (onPage.length > 0) return { step: 'jsonld', jobs: onPage, ...pageValidators };
  tried.push('no JobPosting JSON-LD on the page');

  // A confirmed but empty board is the answer ("no openings"): the costly steps add nothing.
  if (emptyAts) return { step: 'ats', jobs: [], ats: emptyAts, ...NO_VALIDATORS };
  // Likewise a board that failed to answer is a failed fetch, not a reason to try an LLM.
  if (atsError) throw atsError;

  // Step 3: job pages from the sitemap.
  const fromSitemap = await sitemapStep(page.url, fetcher);
  if (fromSitemap.length > 0) return { step: 'sitemap', jobs: fromSitemap, ...NO_VALIDATORS };
  tried.push('no job pages with JSON-LD in the sitemap');

  // Step 4: the page's own API, seen by loading the page once in a real browser.
  let rendered: string | null = null;
  if (deps.browser) {
    try {
      const capture = await deps.browser.capture(page.url);
      rendered = capture.html.trim() ? capture.html : null;
      for (const response of capture.responses) {
        let body: unknown;
        try {
          body = JSON.parse(response.body) as unknown;
        } catch {
          continue;
        }
        const captured = finalize(findJobsInJson(body, response.url) ?? [], response.url);
        if (captured.length === 0 || !looksLikeJobList(captured, response.url)) continue;

        // Later runs call the endpoint with plain fetch, so prove now that this works, and
        // that robots.txt lets us: an endpoint we may not request is not ours to use.
        let direct: PoliteResponse | null = null;
        try {
          direct = await fetcher.get(response.url);
        } catch (err) {
          if (err instanceof CrawlStopError) throw err;
          if (err instanceof UnsafeUrlError) continue;
        }
        if (direct?.blockedByRobots) continue;
        const again =
          direct?.status === 200
            ? finalize(findJobsInJson(parseJsonBody(direct), direct.url) ?? [], direct.url)
            : [];
        if (direct && again.length > 0) {
          return {
            step: 'api',
            jobs: again,
            endpoint: response.url,
            etag: direct.etag,
            lastModified: direct.lastModified,
          };
        }
        // Works in the browser only (cookies, tokens): use the jobs, save no endpoint.
        return { step: 'api', jobs: captured, ...NO_VALIDATORS };
      }
      tried.push('no JSON response in the browser looked like a list of jobs');
    } catch (err) {
      if (err instanceof CrawlStopError) throw err;
      tried.push(`browser capture failed (${describe(err)})`);
    }
  } else {
    tried.push('browser capture not available');
  }

  // Step 5: LLM extraction from the rendered page. The extractor caches by pageHash.
  if (deps.extractor) {
    const markdown = pageToMarkdown(rendered ?? html, page.url);
    if (markdown) {
      const extracted = finalize(
        await deps.extractor.extract({ url: page.url, markdown, pageHash: sha256(markdown) }),
        page.url,
      );
      if (extracted.length > 0) {
        // Validators describe the static HTML; they are no use if the browser rendered more.
        return { step: 'llm', jobs: extracted, ...(rendered ? NO_VALIDATORS : pageValidators) };
      }
    }
    tried.push('LLM extraction found no jobs');
  } else {
    tried.push('LLM extraction not available');
  }

  throw new CustomGiveUpError(url, tried.join('; '));
}

export function createCustomAdapter(deps: CustomAdapterDeps): SourceAdapter {
  return {
    provider: 'custom',
    kind: 'custom',
    attribution: null,
    async fetch(ref) {
      if (!ref.url) throw new Error('custom source has no url');
      let resolution: CustomResolution;
      try {
        resolution = await resolveCustomSource(ref.url, {
          ...deps,
          validators: deps.validatorsFor?.(ref) ?? deps.validators,
        });
      } catch (err) {
        // SourceAdapter contract: a source that does not exist is null, not an error.
        if (err instanceof HttpError && err.status === 404) return null;
        throw err;
      }
      await deps.onResolution?.(ref, resolution);
      return resolution.jobs;
    },
  };
}
