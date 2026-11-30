// Ashby public job posting API. Salary comes structured; unlisted jobs are skipped.
// https://developers.ashbyhq.com/docs/public-job-posting-api
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import type { AtsAdapter, RawJob, SalaryPeriod, WorkplaceType } from './types';
import { clean, firstMatch, joinLocations, toIso } from './util';

const component = z.object({
  compensationType: z.string().nullable().optional(),
  interval: z.string().nullable().optional(),
  currencyCode: z.string().nullable().optional(),
  minValue: z.number().nullable().optional(),
  maxValue: z.number().nullable().optional(),
});

const address = z
  .object({
    postalAddress: z
      .object({
        addressCountry: z.string().nullable().optional(),
        addressRegion: z.string().nullable().optional(),
        addressLocality: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  })
  .nullable()
  .optional();

const job = z.object({
  id: z.string(),
  title: z.string(),
  department: z.string().nullable().optional(),
  team: z.string().nullable().optional(),
  employmentType: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  secondaryLocations: z
    .array(z.object({ location: z.string().nullable().optional(), address }))
    .nullable()
    .optional(),
  publishedAt: z.string().nullable().optional(),
  isListed: z.boolean().optional(),
  isRemote: z.boolean().nullable().optional(),
  workplaceType: z.string().nullable().optional(),
  address,
  jobUrl: z.string(),
  applyUrl: z.string().nullable().optional(),
  descriptionHtml: z.string().nullable().optional(),
  compensation: z
    .object({
      compensationTierSummary: z.string().nullable().optional(),
      scrapeableCompensationSalarySummary: z.string().nullable().optional(),
      summaryComponents: z.array(component).nullable().optional(),
    })
    .nullable()
    .optional(),
});

const feed = z.object({ jobs: z.array(job) });

const DETECT = [
  /jobs\.ashbyhq\.com\/([A-Za-z0-9._%-]+)/i,
  /api\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9._%-]+)/i,
];

function workplace(value: string | null | undefined): WorkplaceType | null {
  const v = value?.toLowerCase().replace(/[^a-z]/g, '');
  if (v === 'remote') return 'remote';
  if (v === 'hybrid') return 'hybrid';
  if (v === 'onsite') return 'onsite';
  return null;
}

function period(interval: string | null | undefined): SalaryPeriod | null {
  const v = interval?.toUpperCase() ?? '';
  if (v.includes('YEAR')) return 'year';
  if (v.includes('MONTH')) return 'month';
  if (v.includes('WEEK')) return 'week';
  if (v.includes('DAY')) return 'day';
  if (v.includes('HOUR')) return 'hour';
  return null;
}

export function createAshbyAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'ashby',

    async fetchJobs(slug) {
      const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`;
      const data = await getJson(http, url);
      if (data === null) return null;

      return parseFeed('ashby', feed, data)
        .jobs.filter((j) => j.isListed !== false)
        .map((j): RawJob => {
          const type = workplace(j.workplaceType);
          const salary = j.compensation?.summaryComponents?.find(
            (c) => c.compensationType === 'Salary' && (c.minValue != null || c.maxValue != null),
          );
          const remote = j.isRemote ?? (type ? type === 'remote' : null);
          return {
            sourceId: j.id,
            title: j.title.trim(),
            descriptionHtml: j.descriptionHtml ?? '',
            locationText: joinLocations([
              j.location,
              ...(j.secondaryLocations ?? []).map((s) => s.location),
            ]),
            remoteHint: remote,
            department: clean(j.department) ?? clean(j.team),
            employmentType: clean(j.employmentType),
            salaryText:
              clean(j.compensation?.scrapeableCompensationSalarySummary) ??
              clean(j.compensation?.compensationTierSummary),
            salaryMin: salary?.minValue ?? null,
            salaryMax: salary?.maxValue ?? null,
            salaryCurrency: clean(salary?.currencyCode),
            salaryPeriod: salary ? period(salary.interval) : null,
            applyUrl: j.jobUrl,
            postedAt: toIso(j.publishedAt),
            workplaceType: type ?? (j.isRemote ? 'remote' : null),
            countryHint: clean(j.address?.postalAddress?.addressCountry),
          };
        });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT);
    },
  };
}
