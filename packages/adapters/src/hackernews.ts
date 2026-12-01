// Hacker News "Ask HN: Who is hiring?" monthly thread, read through the public Algolia API
// (https://hn.algolia.com/api). Each top-level comment is one posting. By convention its first
// line is "Company | Role | Location | REMOTE/ONSITE | salary | link"; comments without that
// header are free text and are skipped rather than guessed at.
// applyUrl is the comment itself: that is the posting, and it carries the employer's own
// instructions. Emails in a posting are handled by the normaliser (private contacts table).
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import type { RawJob, SourceAdapter, WorkplaceType } from './types';
import { clean, decodeEntities, toIso } from './util';

export const HACKERNEWS_SEARCH_URL =
  'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=10';
export const hackerNewsItemUrl = (id: number | string) =>
  `https://hn.algolia.com/api/v1/items/${id}`;

/** The newest thread fills up over days, so the one before it is read as well. */
const THREADS_TO_READ = 2;

const search = z.object({
  hits: z.array(z.object({ objectID: z.string(), title: z.string().nullable().optional() })),
});

const comment = z.object({
  id: z.number(),
  text: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
});

const thread = z.object({ id: z.number(), children: z.array(comment) });

const ROLE =
  /engineer|developer|designer|scientist|researcher|architect|manager|analyst|devops|\bsre\b|\bswe\b|\bcto\b|\bvp\b|head of|lead\b|founding|full[- ]?stack|front[- ]?end|back[- ]?end|intern\b|marketer|marketing|sales|recruiter|product\b|programmer|writer|support|operations|counsel|accountant|phd|postdoc|technician|consultant|specialist/i;
const WORKPLACE = /\b(?:remote|on-?site|hybrid|in[- ]office|in[- ]person)\b/i;
const EMPLOYMENT = /\b(?:full[- ]?time|part[- ]?time|contract(?:or)?|freelance|intern(?:ship)?)\b/i;
const SALARY = /[$€£₹]\s?\d|\b\d{2,3}\s?k\b|\b(?:usd|eur|gbp|inr|cad)\b/i;
const URL_ONLY = /^(?:https?:\/\/|www\.)\S+$/i;
const NOT_LOCATION = /\bvisa\b|\bequity\b|\bseries [a-f]\b|\bstage\b|\brequired\b/i;

function plain(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function workplace(header: string): WorkplaceType | null {
  const remote = /\bremote\b/i.test(header);
  const hybrid = /\bhybrid\b/i.test(header);
  const onsite = /\bon-?site\b|\bin[- ]office\b|\bin[- ]person\b/i.test(header);
  if (hybrid) return 'hybrid';
  if (remote && !onsite) return 'remote';
  if (onsite && !remote) return 'onsite';
  return null; // "REMOTE or ONSITE": both are offered
}

/** The employer's own link: the first one in the comment that is not Hacker News. */
function companyWebsite(html: string): string | null {
  for (const match of html.matchAll(/href="([^"]+)"/g)) {
    const href = decodeEntities(match[1] ?? '');
    try {
      const url = new URL(href);
      if (!/^https?:$/.test(url.protocol)) continue;
      if (/(^|\.)ycombinator\.com$/.test(url.hostname)) continue;
      return url.origin;
    } catch {
      // not a URL
    }
  }
  return null;
}

/** One posting from a comment, or null when it has no "A | B | C" header to read. */
export function parseHiringComment(c: z.infer<typeof comment>): RawJob | null {
  const html = c.text ?? '';
  if (!html.trim()) return null;
  const header = plain(html.split(/<p>/i)[0] ?? '');
  const parts = header
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 3) return null;

  const company = (parts[0] ?? '')
    .replace(/\((?:[^)]*)\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!company || company.length > 80) return null;

  const rest = parts.slice(1);
  const title =
    rest.find(
      (part) =>
        ROLE.test(part) && !URL_ONLY.test(part) && !WORKPLACE.test(part) && part.length <= 120,
    ) ?? 'Multiple roles';
  const location = rest.filter(
    (part) =>
      part !== title &&
      !URL_ONLY.test(part) &&
      !SALARY.test(part) &&
      !NOT_LOCATION.test(part) &&
      !(EMPLOYMENT.test(part) && !WORKPLACE.test(part)) &&
      part.length <= 80,
  );
  const type = workplace(header);

  return {
    sourceId: String(c.id),
    title,
    descriptionHtml: html,
    locationText: location.join('; '),
    remoteHint: /\bremote\b/i.test(header) ? true : type ? false : null,
    department: null,
    employmentType: clean(rest.find((part) => EMPLOYMENT.test(part))?.match(EMPLOYMENT)?.[0]),
    salaryText: clean(rest.find((part) => SALARY.test(part) && !URL_ONLY.test(part))),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    applyUrl: `https://news.ycombinator.com/item?id=${c.id}`,
    postedAt: toIso(c.created_at),
    workplaceType: type,
    company: { name: company, website: companyWebsite(html) },
  };
}

export function createHackerNewsAdapter(http: HttpClient): SourceAdapter {
  return {
    provider: 'hackernews',
    kind: 'board',
    attribution: 'Hacker News: Who is hiring',

    async fetch() {
      const found = await getJson(http, HACKERNEWS_SEARCH_URL);
      if (found === null) return null;
      const threads = parseFeed('hackernews', search, found)
        .hits.filter((hit) => /^Ask HN: Who is hiring\?/i.test(hit.title ?? ''))
        .slice(0, THREADS_TO_READ);
      if (threads.length === 0) throw new Error('No "Who is hiring?" thread in the search result');

      const jobs: RawJob[] = [];
      for (const hit of threads) {
        const data = await getJson(http, hackerNewsItemUrl(hit.objectID));
        // A listed thread that cannot be read is a failure, never "no jobs".
        if (data === null) throw new Error(`Hacker News thread ${hit.objectID} not found`);
        for (const child of parseFeed('hackernews', thread, data).children) {
          const job = parseHiringComment(child);
          if (job) jobs.push(job);
        }
      }
      return jobs;
    },
  };
}
