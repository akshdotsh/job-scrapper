// Rippling Recruiting job boards (not documented for outside use, shape taken from live
// responses). The board lives at ats.rippling.com/{handle}/jobs; the JSON behind it is
// api.rippling.com/platform/api/ats/v1/board/{handle}/jobs.
// - The list is one array with a row per job AND location, so a job open in three places
//   appears three times under the same uuid.
// - The description, pay range and posting date need one GET per job.
// - employmentType has its human text in `id` ("Salaried, full-time") and a code in `label`.
// A list that cannot be read in full fails as a whole.
import { z } from 'zod';
import { mapDetails, POLITE_DELAY_MS, required, type DetailOptions } from './details';
import { getJson, parseFeed, type HttpClient } from './http';
import { periodFrom } from './mapping';
import type { RawJob, SourceAdapter } from './types';
import { clean, firstMatch, joinLocations, remoteHintFrom, toIso } from './util';

const text = z.string().nullable().optional();

const row = z.object({
  uuid: z.string(),
  name: z.string(),
  url: text,
  department: z.object({ label: text }).nullable().optional(),
  workLocation: z.object({ label: text }).nullable().optional(),
});

const list = z.array(row);

const detail = z.object({
  uuid: z.string(),
  name: z.string(),
  description: z.object({ company: text, role: text }).nullable().optional(),
  workLocations: z.array(z.string()).nullable().optional(),
  department: z.object({ name: text, base_department: text }).nullable().optional(),
  employmentType: z.object({ label: text, id: text }).nullable().optional(),
  createdOn: text,
  url: text,
  payRangeDetails: z
    .array(
      z.object({
        currency: text,
        frequency: text,
        rangeStart: z.number().nullable().optional(),
        rangeEnd: z.number().nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
});

const DETECT = [
  /ats\.rippling\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)\/jobs/i,
  /api\.rippling\.com\/platform\/api\/ats\/v1\/board\/([A-Za-z0-9_-]+)/i,
];

export function createRipplingAdapter(
  http: HttpClient,
  options: DetailOptions = {},
): SourceAdapter {
  return {
    provider: 'rippling',
    kind: 'ats',
    attribution: null,

    async fetch(ref) {
      const slug = ref.slug;
      if (!slug) throw new Error('rippling source has no slug');
      const base = `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(slug)}/jobs`;
      const data = await getJson(http, base);
      if (data === null) return null;

      // One entry per job, collecting the locations spread over its rows.
      const jobs = new Map<string, { first: z.infer<typeof row>; places: string[] }>();
      for (const r of parseFeed('rippling', list, data)) {
        const entry = jobs.get(r.uuid) ?? { first: r, places: [] };
        if (r.workLocation?.label) entry.places.push(r.workLocation.label);
        jobs.set(r.uuid, entry);
      }

      return mapDetails(
        'rippling',
        [...jobs.values()],
        options,
        POLITE_DELAY_MS,
        async ({ first, places }): Promise<RawJob> => {
          const url = `${base}/${encodeURIComponent(first.uuid)}`;
          const d = parseFeed(
            'rippling',
            detail,
            required('rippling', url, await getJson(http, url)),
          );
          const location = joinLocations(d.workLocations?.length ? d.workLocations : places);
          const pay = d.payRangeDetails?.find((p) => p.rangeStart != null || p.rangeEnd != null);
          return {
            sourceId: d.uuid,
            title: d.name.trim(),
            descriptionHtml: [d.description?.company, d.description?.role]
              .filter((part) => part?.trim())
              .join('\n'),
            locationText: location,
            remoteHint: remoteHintFrom(location, d.name),
            department:
              clean(first.department?.label) ??
              clean(d.department?.base_department) ??
              clean(d.department?.name),
            employmentType: clean(d.employmentType?.id) ?? clean(d.employmentType?.label),
            salaryText: null,
            salaryMin: pay?.rangeStart ?? null,
            salaryMax: pay?.rangeEnd ?? null,
            salaryCurrency: pay ? clean(pay.currency) : null,
            salaryPeriod: pay ? periodFrom(pay.frequency) : null,
            applyUrl:
              clean(d.url) ??
              clean(first.url) ??
              `https://ats.rippling.com/${encodeURIComponent(slug)}/jobs/${d.uuid}`,
            postedAt: toIso(d.createdOn),
          };
        },
      );
    },

    detect(urlOrHtml) {
      const slug = firstMatch(urlOrHtml, DETECT, ['api']);
      return slug ? { slug, url: null } : null;
    },
  };
}
