// SmartRecruiters Posting API. The list is paginated and has summaries only, so every posting
// costs one more request for its description. A list that cannot be read in full fails as a
// whole: a page or posting that goes missing never produces a shorter list.
// An unknown company id answers 200 with zero postings, not 404, so it comes back as [].
// https://developers.smartrecruiters.com/docs/endpoints
import { z } from 'zod';
import { mapDetails, assertUnderCap, required, type DetailOptions } from './details';
import { getJson, parseFeed, type HttpClient } from './http';
import { joinPlace } from './mapping';
import type { AtsAdapter, RawJob, WorkplaceType } from './types';
import { clean, firstMatch, toIso } from './util';

const PAGE_SIZE = 100;

const label = z.object({ label: z.string().nullable().optional() }).nullable().optional();

const location = z
  .object({
    city: z.string().nullable().optional(),
    region: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    remote: z.boolean().nullable().optional(),
    hybrid: z.boolean().nullable().optional(),
    fullLocation: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const summary = z.object({
  id: z.string(),
  name: z.string(),
  releasedDate: z.string().nullable().optional(),
  location,
  department: label,
  typeOfEmployment: label,
});

const list = z.object({
  totalFound: z.number(),
  content: z.array(summary),
});

const section = z
  .object({
    title: z.string().nullable().optional(),
    text: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const posting = summary.extend({
  postingUrl: z.string().nullable().optional(),
  jobAd: z.object({
    sections: z.object({
      companyDescription: section,
      jobDescription: section,
      qualifications: section,
      additionalInformation: section,
    }),
  }),
});

const DETECT = [
  /(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i,
  /api\.smartrecruiters\.com\/v1\/companies\/([A-Za-z0-9_-]+)/i,
];
// Paths on jobs.smartrecruiters.com that are not a company.
const RESERVED = ['external-referrals', 'oneclick-ui', 'sr-jobs', 'company'];

type Posting = z.infer<typeof posting>;

function buildDescription(p: Posting): string {
  const s = p.jobAd.sections;
  return [s.companyDescription, s.jobDescription, s.qualifications, s.additionalInformation]
    .filter((part) => part?.text?.trim())
    .map((part) => (part?.title ? `<h3>${part.title}</h3>\n${part.text}` : (part?.text ?? '')))
    .join('\n');
}

function workplace(loc: Posting['location']): WorkplaceType | null {
  if (loc?.remote) return 'remote';
  if (loc?.hybrid) return 'hybrid';
  return loc?.remote === false && loc.hybrid === false ? 'onsite' : null;
}

export function createSmartRecruitersAdapter(
  http: HttpClient,
  options: DetailOptions = {},
): AtsAdapter {
  return {
    ats: 'smartrecruiters',

    async fetchJobs(slug) {
      const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings`;
      const ids = new Set<string>();
      let total = 0;
      for (let offset = 0; offset === 0 || offset < total; offset += PAGE_SIZE) {
        const url = `${base}?limit=${PAGE_SIZE}&offset=${offset}`;
        const data = await getJson(http, url);
        if (data === null && offset === 0) return null;
        const page = parseFeed('smartrecruiters', list, required('smartrecruiters', url, data));
        if (offset === 0) {
          total = page.totalFound;
          // Checked before any detail request is spent.
          assertUnderCap('smartrecruiters', total, options);
        }
        if (page.content.length === 0) break;
        for (const s of page.content) ids.add(s.id);
      }

      // A documented public API: no pause between requests by default.
      return mapDetails('smartrecruiters', [...ids], options, 0, async (id): Promise<RawJob> => {
        const url = `${base}/${encodeURIComponent(id)}`;
        const data = required('smartrecruiters', url, await getJson(http, url));
        const p = parseFeed('smartrecruiters', posting, data);
        const loc = p.location;
        const type = workplace(loc);
        return {
          sourceId: p.id,
          title: p.name.trim(),
          descriptionHtml: buildDescription(p),
          // fullLocation leaves a hole when there is no region: "Vienna, , Austria".
          locationText:
            joinPlace((loc?.fullLocation ?? '').split(',')) ||
            joinPlace([loc?.city, loc?.region, loc?.country]),
          remoteHint: loc?.remote ?? null,
          department: clean(p.department?.label),
          employmentType: clean(p.typeOfEmployment?.label),
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          applyUrl:
            clean(p.postingUrl) ??
            `https://jobs.smartrecruiters.com/${encodeURIComponent(slug)}/${encodeURIComponent(p.id)}`,
          postedAt: toIso(p.releasedDate),
          workplaceType: type,
          countryHint: clean(loc?.country)?.toUpperCase() ?? null,
        };
      });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT, RESERVED);
    },
  };
}
