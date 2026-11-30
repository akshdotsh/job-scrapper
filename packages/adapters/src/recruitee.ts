// TEMPORARY ADAPTER. Recruitee's docs say calls to this endpoint without a company token will
// return 401 after 10 February 2027. From then on every fetch here throws HttpError(401) and
// the sources need a token-based replacement or another route.
// https://docs.recruitee.com/reference/authentication-1
//
// Recruitee Careers Site API: one call returns every offer with its description.
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import { isHostLabel, periodFrom, toNumber } from './mapping';
import type { AtsAdapter, RawJob, WorkplaceType } from './types';
import { clean, firstMatch, joinLocations, toIso } from './util';

const amount = z.union([z.string(), z.number()]).nullable().optional();

const offer = z.object({
  id: z.number(),
  title: z.string(),
  status: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  requirements: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  country_code: z.string().nullable().optional(),
  remote: z.boolean().nullable().optional(),
  hybrid: z.boolean().nullable().optional(),
  on_site: z.boolean().nullable().optional(),
  department: z.string().nullable().optional(),
  employment_type_code: z.string().nullable().optional(),
  salary: z
    .object({
      min: amount,
      max: amount,
      period: z.string().nullable().optional(),
      currency: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  careers_url: z.string(),
  published_at: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
});

const feed = z.object({ offers: z.array(offer) });

const DETECT = [/\/\/([A-Za-z0-9-]+)\.recruitee\.com/i];
const RESERVED = ['www', 'api', 'app', 'auth', 'docs', 'support', 'help', 'careers'];

function workplace(o: z.infer<typeof offer>): WorkplaceType | null {
  if (o.remote) return 'remote';
  if (o.hybrid) return 'hybrid';
  if (o.on_site) return 'onsite';
  return null;
}

export function createRecruiteeAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'recruitee',

    async fetchJobs(slug) {
      if (!isHostLabel(slug)) return null;
      const data = await getJson(http, `https://${slug}.recruitee.com/api/offers/`);
      if (data === null) return null;

      return parseFeed('recruitee', feed, data)
        .offers.filter((o) => !o.status || o.status === 'published')
        .map((o): RawJob => {
          const type = workplace(o);
          const parts = [o.description ?? ''];
          if (o.requirements?.trim()) parts.push(`<h3>Requirements</h3>\n${o.requirements}`);
          return {
            sourceId: String(o.id),
            title: o.title.trim(),
            descriptionHtml: parts.filter(Boolean).join('\n'),
            // `location` is what the company typed ("Remote job"); city and country anchor it.
            locationText: joinLocations([
              o.location,
              [o.city, o.country].filter(Boolean).join(', '),
            ]),
            remoteHint: o.remote ?? null,
            department: clean(o.department),
            employmentType: clean(o.employment_type_code),
            salaryText: null,
            salaryMin: toNumber(o.salary?.min),
            salaryMax: toNumber(o.salary?.max),
            salaryCurrency: clean(o.salary?.currency),
            salaryPeriod: periodFrom(o.salary?.period),
            // Often the company's own domain rather than {company}.recruitee.com.
            applyUrl: o.careers_url,
            // "2026-11-25 07:53:59 UTC"
            postedAt: toIso(o.published_at ?? o.created_at),
            workplaceType: type,
            countryHint: clean(o.country_code),
          };
        });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT, RESERVED);
    },
  };
}
