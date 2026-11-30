// Ladder step 3: job detail pages listed in the site's sitemap.
// https://www.sitemaps.org/protocol.html
import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';

const entry = z.object({ loc: z.string().trim().min(1) });
const entries = z.array(z.unknown()).catch([]);
const document = z.object({
  urlset: z.object({ url: entries.optional() }).optional().catch(undefined),
  sitemapindex: z.object({ sitemap: entries.optional() }).optional().catch(undefined),
});

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => name === 'url' || name === 'sitemap',
});

// A path segment that says "job", followed by something: the listing page itself is not a job.
const JOB_PATH = /\/(careers|jobs|job|positions|openings)\/[^/?#]/i;

export interface ParsedSitemap {
  /** Page URLs of a <urlset>. */
  urls: string[];
  /** Child sitemap URLs of a <sitemapindex>. */
  sitemaps: string[];
}

function locs(items: unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const item of items ?? []) {
    const parsed = entry.safeParse(item);
    if (!parsed.success) continue;
    try {
      const url = new URL(parsed.data.loc);
      if (url.protocol === 'http:' || url.protocol === 'https:') out.push(url.href);
    } catch {
      // not a URL: skip the entry
    }
  }
  return [...new Set(out)];
}

/** Reads a sitemap or a sitemap index. Anything else (an HTML error page) gives two empty lists. */
export function parseSitemap(xml: string): ParsedSitemap {
  let raw: unknown;
  try {
    raw = parser.parse(xml);
  } catch {
    return { urls: [], sitemaps: [] };
  }
  const parsed = document.safeParse(raw);
  if (!parsed.success) return { urls: [], sitemaps: [] };
  return {
    urls: locs(parsed.data.urlset?.url),
    sitemaps: locs(parsed.data.sitemapindex?.sitemap),
  };
}

export function isJobUrl(url: string): boolean {
  try {
    return JOB_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * URLs in a sitemap that look like individual job pages (/careers/x, /jobs/x, /job/x,
 * /positions/x, /openings/x). For a sitemap index this is empty: use parseSitemap().sitemaps
 * and call this on each child.
 */
export function sitemapJobUrls(xml: string): string[] {
  return parseSitemap(xml).urls.filter(isJobUrl);
}
