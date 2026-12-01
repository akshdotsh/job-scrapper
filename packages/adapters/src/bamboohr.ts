// BambooHR careers site (the JSON its own careers page loads; not documented for outside use,
// shape taken from live responses).
// - /careers/list has no description, so each opening costs one GET of /careers/{id}/detail.
// - An unknown subdomain does not answer 404: it redirects to www.bamboohr.com. That is read
//   from the final URL and reported as "does not exist".
// - locationType "1" was seen on remote openings (no office address). "0" and "2" are left
//   unmapped: their meaning was not confirmed against live data.
// A list that cannot be read in full fails as a whole.
import { z } from 'zod';
import { mapDetails, POLITE_DELAY_MS, required, type DetailOptions } from './details';
import { FeedShapeError, getJson, HttpError, parseFeed, type HttpClient } from './http';
import { isHostLabel, joinPlace } from './mapping';
import type { RawJob, SourceAdapter } from './types';
import { clean, firstMatch, remoteHintFrom, toIso } from './util';

const text = z.string().nullable().optional();

const summary = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  jobOpeningName: z.string(),
  isRemote: z.boolean().nullable().optional(),
});

const list = z.object({ result: z.array(summary) });

const detail = z.object({
  result: z.object({
    jobOpening: z.object({
      jobOpeningShareUrl: text,
      jobOpeningName: z.string(),
      departmentLabel: text,
      employmentStatusLabel: text,
      location: z.object({ city: text, state: text, addressCountry: text }).nullable().optional(),
      atsLocation: z.object({ country: text, state: text, city: text }).nullable().optional(),
      description: text,
      compensation: text,
      datePosted: text,
      locationType: z.union([z.string(), z.number()]).nullable().optional(),
    }),
  }),
});

const DETECT = [/\/\/([A-Za-z0-9-]+)\.bamboohr\.com/i];
const RESERVED = [
  'www',
  'api',
  'app',
  'documentation',
  'help',
  'status',
  'partners',
  'marketplace',
];

export function createBambooHrAdapter(
  http: HttpClient,
  options: DetailOptions = {},
): SourceAdapter {
  return {
    provider: 'bamboohr',
    kind: 'ats',
    attribution: null,

    async fetch(ref) {
      const slug = ref.slug;
      if (!slug) throw new Error('bamboohr source has no slug');
      if (!isHostLabel(slug)) return null;
      const host = `${slug.toLowerCase()}.bamboohr.com`;
      const listUrl = `https://${host}/careers/list`;

      const res = await http.request(listUrl);
      if (res.status === 404) return null;
      // Redirected to the marketing site: there is no such account.
      if (new URL(res.url).hostname.toLowerCase() !== host) return null;
      if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, listUrl);
      let data: unknown;
      try {
        data = JSON.parse(res.text) as unknown;
      } catch {
        throw new FeedShapeError(
          'bamboohr',
          `body is not JSON (starts "${res.text.slice(0, 60)}")`,
        );
      }
      const openings = parseFeed('bamboohr', list, data).result;

      return mapDetails(
        'bamboohr',
        openings,
        options,
        POLITE_DELAY_MS,
        async (s): Promise<RawJob> => {
          const url = `https://${host}/careers/${encodeURIComponent(s.id)}/detail`;
          const body = required('bamboohr', url, await getJson(http, url));
          const o = parseFeed('bamboohr', detail, body).result.jobOpening;
          const office = joinPlace([
            o.location?.city,
            o.location?.state,
            o.location?.addressCountry,
          ]);
          const ats = joinPlace([
            o.atsLocation?.city,
            o.atsLocation?.state,
            o.atsLocation?.country,
          ]);
          const location = office || ats;
          const remote = String(o.locationType ?? '') === '1' || s.isRemote === true;
          return {
            sourceId: s.id,
            title: o.jobOpeningName.trim(),
            descriptionHtml: o.description ?? '',
            locationText: location,
            remoteHint: remote ? true : remoteHintFrom(location, o.jobOpeningName),
            department: clean(o.departmentLabel),
            // The company's own label ("FTE", "Full-Time", sometimes just "Active").
            employmentType: clean(o.employmentStatusLabel),
            // Free text as typed: "$110,000 - $120,000", "GBP 32,000 - 35,000".
            salaryText: clean(o.compensation),
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            applyUrl: clean(o.jobOpeningShareUrl) ?? `https://${host}/careers/${s.id}`,
            postedAt: toIso(o.datePosted),
            workplaceType: remote ? 'remote' : null,
            countryHint: clean(o.location?.addressCountry) ?? clean(o.atsLocation?.country),
          };
        },
      );
    },

    detect(urlOrHtml) {
      const slug = firstMatch(urlOrHtml, DETECT, RESERVED);
      return slug ? { slug, url: null } : null;
    },
  };
}
