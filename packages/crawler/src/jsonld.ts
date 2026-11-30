// Ladder step 2: schema.org JobPosting blocks that companies publish for Google.
// https://schema.org/JobPosting  https://developers.google.com/search/docs/appearance/structured-data/job-posting
import {
  decodeEntities,
  joinLocations,
  remoteHintFrom,
  toIso,
  type RawJob,
  type SalaryPeriod,
} from '@branchroles/adapters';
import * as cheerio from 'cheerio';
import { z } from 'zod';
import { absoluteHttps, sha256 } from './urls';

// JSON-LD in the wild is loose: any field may be null, a bare string, an object or a list.
// Each leaf falls back to null so one odd field never costs the whole posting.
const text = z.union([z.string(), z.number()]).transform((v) => String(v).trim());
const optText = text.nullish().catch(null);
const amount = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\s*[\d.,]+\s*$/)
      .transform((s) => Number(s.replace(/,/g, ''))),
  ])
  .refine((n) => Number.isFinite(n));
const optAmount = amount.nullish().catch(null);

const named = z.union([text, z.object({ name: text }).transform((o) => o.name)]);

const address = z.object({
  addressLocality: optText,
  addressRegion: optText,
  addressCountry: named.nullish().catch(null),
});

const place = z.union([
  text.transform((name) => ({ name, address: null })),
  z.object({ name: optText, address: z.union([text, address]).nullish().catch(null) }),
]);

const organization = z.union([
  text.transform((name) => ({ name, sameAs: null, url: null, logo: null })),
  z.object({
    name: text,
    sameAs: optText,
    url: optText,
    logo: z
      .union([text, z.object({ url: text }).transform((o) => o.url)])
      .nullish()
      .catch(null),
  }),
]);

const identifier = z.union([text, z.object({ value: text }).transform((o) => o.value)]);

const quantitative = z.object({
  value: optAmount,
  minValue: optAmount,
  maxValue: optAmount,
  unitText: optText,
});

const monetary = z.object({
  currency: optText,
  value: z.union([amount, quantitative]).nullish().catch(null),
  minValue: optAmount,
  maxValue: optAmount,
  unitText: optText,
});

function read<T>(schema: z.ZodType<T>, value: unknown): T | null {
  if (value === null || value === undefined) return null;
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

function list(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJobPosting(node: Record<string, unknown>): boolean {
  return list(node['@type']).some(
    (t) => typeof t === 'string' && /(^|[/:#])JobPosting$/i.test(t.trim()),
  );
}

/** Finds JobPosting nodes anywhere in a block: top level, arrays, @graph, ItemList items. */
function collectPostings(node: unknown, depth: number, out: Record<string, unknown>[]): void {
  if (depth > 6) return;
  if (Array.isArray(node)) {
    for (const item of node) collectPostings(item, depth + 1, out);
    return;
  }
  if (!isRecord(node)) return;
  if (isJobPosting(node)) {
    out.push(node);
    return;
  }
  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) collectPostings(value, depth + 1, out);
  }
}

function parseBlock(raw: string): unknown {
  const body = raw
    .trim()
    .replace(/^<!--|-->$/g, '')
    .replace(/^\/\/\s*<!\[CDATA\[|\/\/\s*\]\]>$/g, '')
    .trim();
  if (!body) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    // Hand-written blocks often contain raw line breaks inside strings, which JSON forbids.
    try {
      return JSON.parse(body.replace(/[\r\n\t]+/g, ' ')) as unknown;
    } catch {
      return null;
    }
  }
}

function period(unit: string | null | undefined): SalaryPeriod | null {
  const v = unit?.toLowerCase() ?? '';
  if (v.includes('hour')) return 'hour';
  if (v.includes('day')) return 'day';
  if (v.includes('week')) return 'week';
  if (v.includes('month')) return 'month';
  if (v.includes('year') || v.includes('annual')) return 'year';
  return null;
}

interface Salary {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: SalaryPeriod | null;
  text: string | null;
}

function salaryFrom(posting: Record<string, unknown>): Salary {
  const none: Salary = { min: null, max: null, currency: null, period: null, text: null };
  const base = posting.baseSalary;
  const currency = read(text, posting.salaryCurrency) || null;
  const flat = read(amount, base);
  if (flat !== null) return { ...none, min: flat, max: flat, currency };
  if (typeof base === 'string') return { ...none, currency, text: base.trim() || null };

  const money = read(monetary, base);
  if (!money) return { ...none, currency };
  const value = money.value;
  const range = typeof value === 'object' && value !== null ? value : null;
  const single = typeof value === 'number' ? value : (range?.value ?? null);
  return {
    min: range?.minValue ?? money.minValue ?? single,
    max: range?.maxValue ?? money.maxValue ?? single,
    currency: money.currency || currency,
    period: period(range?.unitText ?? money.unitText),
    text: null,
  };
}

interface Where {
  locationText: string;
  country: string | null;
  remote: boolean;
}

function locationFrom(posting: Record<string, unknown>): Where {
  const names: string[] = [];
  let country: string | null = null;
  for (const item of list(posting.jobLocation)) {
    const p = read(place, item);
    if (!p) continue;
    if (typeof p.address === 'string') {
      names.push(p.address);
    } else if (p.address) {
      const parts = [p.address.addressLocality, p.address.addressRegion, p.address.addressCountry];
      names.push(parts.filter(Boolean).join(', ') || (p.name ?? ''));
      country ??= p.address.addressCountry || null;
    } else {
      names.push(p.name ?? '');
    }
  }

  const remote = list(posting.jobLocationType).some(
    (t) => typeof t === 'string' && /telecommute/i.test(t),
  );
  const allowed = list(posting.applicantLocationRequirements)
    .map((item) => read(named, item))
    .filter((name): name is string => Boolean(name));

  let locationText = joinLocations(names);
  if (remote && !locationText) {
    locationText = allowed.length > 0 ? `Remote (${allowed.join(', ')})` : 'Remote';
    country ??= allowed[0] ?? null;
  }
  return { locationText, country, remote };
}

function toRawJob(
  posting: Record<string, unknown>,
  pageUrl: string,
  pageIsThePosting: boolean,
): RawJob | null {
  const title = read(text, posting.title) || read(text, posting.name);
  if (!title) return null;

  const where = locationFrom(posting);
  const salary = salaryFrom(posting);
  const postingUrl = absoluteHttps(read(text, posting.url), pageUrl);
  const applyUrl = postingUrl ?? absoluteHttps(pageUrl);
  if (!applyUrl) return null;

  const description = read(text, posting.description) ?? '';
  const org = read(organization, posting.hiringOrganization);
  const employment = list(posting.employmentType)
    .map((item) => read(text, item))
    .filter((v): v is string => Boolean(v));

  return {
    sourceId:
      read(identifier, posting.identifier) ||
      postingUrl ||
      (pageIsThePosting ? applyUrl : sha256(`${title}\n${where.locationText}`).slice(0, 32)),
    title,
    // Some sites entity-escape the HTML a second time inside the JSON string.
    descriptionHtml:
      description.includes('&lt;') && !description.includes('<')
        ? decodeEntities(description)
        : description,
    locationText: where.locationText,
    remoteHint: where.remote ? true : remoteHintFrom(where.locationText, title),
    department: null,
    employmentType: employment.length > 0 ? employment.join(', ') : null,
    salaryText: salary.text,
    salaryMin: salary.min,
    salaryMax: salary.max,
    salaryCurrency: salary.currency,
    salaryPeriod: salary.period,
    applyUrl,
    postedAt: toIso(read(text, posting.datePosted)),
    workplaceType: where.remote ? 'remote' : null,
    countryHint: where.country,
    company: org?.name
      ? {
          name: org.name,
          website: absoluteHttps(org.sameAs) ?? absoluteHttps(org.url),
          logoUrl: absoluteHttps(org.logo, pageUrl),
        }
      : null,
  };
}

export interface JsonLdOptions {
  /**
   * The page is one job's detail page (a sitemap hit), so a lone posting with neither an
   * identifier nor a url is identified by the page URL instead of a title hash.
   */
  pageIsPosting?: boolean;
}

/** Every JobPosting on the page as a RawJob. Broken blocks are skipped, never fatal. */
export function extractJsonLdJobs(
  html: string,
  pageUrl: string,
  options: JsonLdOptions = {},
): RawJob[] {
  if (!/ld\+json/i.test(html)) return [];
  const $ = cheerio.load(html);
  const postings: Record<string, unknown>[] = [];
  $('script').each((_, el) => {
    if (!/ld\+json/i.test($(el).attr('type') ?? '')) return;
    collectPostings(parseBlock($(el).text()), 0, postings);
  });

  const single = Boolean(options.pageIsPosting) && postings.length === 1;
  const seen = new Set<string>();
  const jobs: RawJob[] = [];
  for (const posting of postings) {
    const job = toRawJob(posting, pageUrl, single);
    if (job && !seen.has(job.sourceId)) {
      seen.add(job.sourceId);
      jobs.push(job);
    }
  }
  return jobs;
}
