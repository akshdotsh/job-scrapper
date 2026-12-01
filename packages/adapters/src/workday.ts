// Workday career sites ("cxs" endpoints the site's own front end calls; not documented for
// outside use, shape taken from live responses).
// - The source is the full board URL in ref.url, e.g.
//   https://acme.wd5.myworkdayjobs.com/en-US/External. Tenant, data centre and site come from it.
// - The list is a POST, 20 postings at a time. `total` is only filled on the first page (later
//   pages say 0) and appears capped at 2000.
// - The description needs one GET per posting.
// A list that cannot be read in full fails as a whole.
import { z } from 'zod';
import {
  assertUnderCap,
  mapDetails,
  POLITE_DELAY_MS,
  required,
  type DetailOptions,
} from './details';
import { getJson, parseFeed, type HttpClient } from './http';
import type { RawJob, SourceAdapter, SourceRef, WorkplaceType } from './types';
import { clean, joinLocations, toIso } from './util';

const PAGE_SIZE = 20;

const summary = z.object({
  title: z.string(),
  externalPath: z.string(),
  locationsText: z.string().nullable().optional(),
});

const list = z.object({
  total: z.number(),
  jobPostings: z.array(summary),
});

const country = z
  .object({
    descriptor: z.string().nullable().optional(),
    alpha2Code: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const detail = z.object({
  jobPostingInfo: z.object({
    id: z.string().nullable().optional(),
    title: z.string(),
    jobDescription: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    additionalLocations: z.array(z.string()).nullable().optional(),
    startDate: z.string().nullable().optional(),
    timeType: z.string().nullable().optional(),
    jobPostingId: z.string().nullable().optional(),
    remoteType: z.string().nullable().optional(),
    externalUrl: z.string().nullable().optional(),
    country,
    jobRequisitionLocation: z.object({ country }).nullable().optional(),
  }),
});

interface Board {
  origin: string;
  tenant: string;
  site: string;
}

const HOST = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/i;
const LOCALE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;

/** Reads tenant and site from a board URL (or from one of its cxs API URLs). */
export function parseWorkdayUrl(input: string): Board | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const tenant = HOST.exec(url.hostname)?.[1];
  if (!tenant) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const site =
    segments[0] === 'wday' && segments[1] === 'cxs'
      ? segments[3]
      : segments.find((s) => !LOCALE.test(s));
  if (!site) return null;
  return { origin: `https://${url.hostname.toLowerCase()}`, tenant, site };
}

const BOARD_URL =
  /https?:\/\/[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com(?:\/wday\/cxs\/[a-z0-9-]+\/[A-Za-z0-9_-]+|(?:\/[a-z]{2}-[A-Za-z]{2,4})?\/[A-Za-z0-9_-]+)/gi;

// Labels are set by each tenant ("Open to Remote", "Partially Remote", "Hybrid", "On-site").
function workplace(remoteType: string | null | undefined): WorkplaceType | null {
  const v = remoteType?.toLowerCase() ?? '';
  if (v.includes('hybrid') || v.includes('partial')) return 'hybrid';
  if (v.includes('remote')) return 'remote';
  if (/on-?site|in[- ]office/.test(v)) return 'onsite';
  return null;
}

export function createWorkdayAdapter(http: HttpClient, options: DetailOptions = {}): SourceAdapter {
  return {
    provider: 'workday',
    kind: 'ats',
    attribution: null,

    async fetch(ref: SourceRef) {
      const board = ref.url ? parseWorkdayUrl(ref.url) : null;
      if (!board) {
        throw new Error(
          `workday source needs the full board URL (https://{tenant}.wd{N}.myworkdayjobs.com/{site}), got "${ref.url ?? ''}"`,
        );
      }
      const base = `${board.origin}/wday/cxs/${encodeURIComponent(board.tenant)}/${encodeURIComponent(board.site)}`;

      const paths = new Set<string>();
      let total = 0;
      for (let offset = 0; offset === 0 || offset < total; offset += PAGE_SIZE) {
        const data = await getJson(http, `${base}/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset, searchText: '' }),
        });
        // An unknown site answers 404 on the first page.
        if (data === null && offset === 0) return null;
        const page = parseFeed(
          'workday',
          list,
          required('workday', `${base}/jobs (offset ${offset})`, data),
        );
        if (offset === 0) {
          total = page.total;
          assertUnderCap('workday', total, options);
        }
        if (page.jobPostings.length === 0) break;
        for (const posting of page.jobPostings) paths.add(posting.externalPath);
      }

      return mapDetails(
        'workday',
        [...paths],
        options,
        POLITE_DELAY_MS,
        async (path): Promise<RawJob> => {
          const url = `${base}${path}`;
          const data = required('workday', url, await getJson(http, url));
          const info = parseFeed('workday', detail, data).jobPostingInfo;
          const location = joinLocations([info.location, ...(info.additionalLocations ?? [])]);
          const type = workplace(info.remoteType);
          return {
            sourceId: clean(info.id) ?? clean(info.jobPostingId) ?? path.split('/').pop() ?? path,
            title: info.title.trim(),
            descriptionHtml: info.jobDescription ?? '',
            locationText: location,
            remoteHint:
              type === 'remote' ? true : type ? false : /\bremote\b/i.test(location) || null,
            department: null,
            employmentType: clean(info.timeType),
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            applyUrl: clean(info.externalUrl) ?? `${board.origin}/${board.site}${path}`,
            // The day the posting went live; `postedOn` is only relative text ("Posted Today").
            postedAt: toIso(info.startDate),
            workplaceType: type,
            countryHint:
              clean(info.country?.alpha2Code) ??
              clean(info.jobRequisitionLocation?.country?.alpha2Code) ??
              clean(info.country?.descriptor),
          };
        },
      );
    },

    detect(urlOrHtml) {
      for (const match of urlOrHtml.matchAll(BOARD_URL)) {
        const board = parseWorkdayUrl(match[0]);
        if (!board) continue;
        // The cxs form is rewritten to the page a person would open.
        const url = match[0].includes('/wday/cxs/')
          ? `${board.origin}/${board.site}`
          : match[0].replace(/^http:/i, 'https:');
        return { slug: null, url };
      }
      return null;
    },
  };
}
