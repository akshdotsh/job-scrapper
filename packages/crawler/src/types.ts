// Public contract of the crawler package. The worker and the website code against these.
import type { DetectedSource, RawJob, Registry } from '@branchroles/adapters';

export interface PoliteResponse {
  /** HTTP status; 304 when the validators matched; 0 when robots.txt disallows the path. */
  status: number;
  text: string;
  contentType: string | null;
  etag: string | null;
  lastModified: string | null;
  /** The final URL after redirects. */
  url: string;
  blockedByRobots: boolean;
}

export interface PoliteGetOptions {
  /** Validators from the previous fetch: sent as If-None-Match / If-Modified-Since. */
  etag?: string | null;
  lastModified?: string | null;
}

/**
 * Fetches pages like a guest: robots.txt honoured, one request at a time per domain at least
 * two seconds apart, identifying User-Agent, conditional requests.
 * Throws CrawlStopError on 403 or 429: stop and try again the next day.
 */
export interface PoliteFetcher {
  get(url: string, options?: PoliteGetOptions): Promise<PoliteResponse>;
}

export interface DetectionResult {
  /** The source found for this company, already confirmed by calling its feed. */
  found: (DetectedSource & { jobCount: number; via: 'page' | 'probe' }) | null;
  pagesChecked: string[];
  /** Why nothing was found or why checking stopped early, for the summary. */
  note: string | null;
}

export interface DetectionDeps {
  fetcher: PoliteFetcher;
  registry: Registry;
  /** Company name, used for slug probing (acme, acmehq, acme-inc). */
  companyName?: string;
}

export type LadderStep = 'ats' | 'jsonld' | 'sitemap' | 'api' | 'llm';

export interface CustomResolution {
  step: LadderStep;
  jobs: RawJob[];
  /** Step 'ats': the embedded ATS that should replace this custom source. */
  ats?: DetectedSource;
  /** Step 'api': the JSON endpoint to save in sources.url so later runs call it directly. */
  endpoint?: string;
  /** Validators of the page, to store for the next conditional request. */
  etag: string | null;
  lastModified: string | null;
}

/** Step 5: turns a rendered page (as markdown) into jobs. Implemented with an LLM by the worker. */
export interface PageExtractor {
  extract(input: { url: string; markdown: string; pageHash: string }): Promise<RawJob[]>;
}

/** Step 4: loads a page in a real browser and reports the JSON responses it made. */
export interface BrowserCapture {
  capture(url: string): Promise<{ html: string; responses: { url: string; body: string }[] }>;
}
