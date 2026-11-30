// Workable public widget API. One call returns every published job with its description.
// An unknown account answers 404. No salary field.
// https://workable.readme.io/docs/jobs-1
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import { joinPlace } from './mapping';
import type { AtsAdapter, RawJob } from './types';
import { clean, firstMatch, joinLocations, toIso } from './util';

const place = z.object({
  country: z.string().nullable().optional(),
  countryCode: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  hidden: z.boolean().nullable().optional(),
});

const job = z.object({
  shortcode: z.string(),
  title: z.string(),
  url: z.string(),
  description: z.string().nullable().optional(),
  employment_type: z.string().nullable().optional(),
  telecommuting: z.boolean().nullable().optional(),
  department: z.string().nullable().optional(),
  published_on: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  locations: z.array(place).nullable().optional(),
});

const feed = z.object({ jobs: z.array(job) });

const DETECT = [
  /apply\.workable\.com\/api\/v1\/widget\/accounts\/([A-Za-z0-9_-]+)/i,
  /workable\.com\/api\/accounts\/([A-Za-z0-9_-]+)/i,
  /apply\.workable\.com\/([A-Za-z0-9_-]+)/i,
  /\/\/([A-Za-z0-9-]+)\.workable\.com/i,
];
// 'j' is the short job link apply.workable.com/j/{shortcode}; the rest are Workable's own hosts.
const RESERVED = ['j', 'api', 'apply', 'www', 'help', 'jobs', 'careers', 'resources', 'get'];

export function createWorkableAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'workable',

    async fetchJobs(slug) {
      const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`;
      const data = await getJson(http, url);
      if (data === null) return null;
      return parseFeed('workable', feed, data).jobs.map((j): RawJob => {
        const shown = (j.locations ?? []).filter((l) => !l.hidden);
        const location =
          joinLocations(shown.map((l) => joinPlace([l.city, l.region, l.country]))) ||
          joinPlace([j.city, j.state, j.country]);
        const remote = j.telecommuting ?? null;
        return {
          sourceId: j.shortcode,
          title: j.title.trim(),
          descriptionHtml: j.description ?? '',
          locationText: location,
          remoteHint: remote,
          department: clean(j.department),
          employmentType: clean(j.employment_type),
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          applyUrl: j.url,
          postedAt: toIso(j.published_on ?? j.created_at),
          workplaceType: remote ? 'remote' : null,
          countryHint: clean(shown[0]?.countryCode) ?? clean(j.country),
        };
      });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT, RESERVED);
    },
  };
}
