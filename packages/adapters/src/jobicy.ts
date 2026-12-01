// Jobicy remote jobs API. 100 jobs a page, newest first; `nextCursor` is passed back as
// ?cursor= until `hasMore` is false. Cursors expire after 24 hours.
// Terms (from the feed's own notice and https://jobicy.com/jobs-rss-feed): credit Jobicy with
// a link, and keep apply links pointing at the job's page on Jobicy. So applyUrl is the Jobicy
// URL and attribution is 'Jobicy'.
// This is a window on the board, not all of it: only `maxPages` pages are read.
import { z } from 'zod';
import { required } from './details';
import { getJson, parseFeed, type HttpClient } from './http';
import { periodFrom } from './mapping';
import type { RawJob, SourceAdapter } from './types';
import { clean, decodeEntities, toIso } from './util';

const text = z.string().nullable().optional();
const strings = z.array(z.string()).nullable().optional();

const job = z.object({
  id: z.union([z.number(), z.string()]).transform(String),
  url: z.string(),
  jobTitle: z.string(),
  companyName: z.string(),
  companyLogo: text,
  jobIndustry: strings,
  jobType: strings,
  jobGeo: text,
  jobDescription: text,
  pubDate: text,
  salaryMin: z.number().nullable().optional(),
  salaryMax: z.number().nullable().optional(),
  salaryCurrency: text,
  salaryPeriod: text,
});

const feed = z.object({
  jobs: z.array(job),
  nextCursor: text,
  hasMore: z.boolean().nullable().optional(),
});

export const JOBICY_URL = 'https://jobicy.com/api/jobs';

export interface BoardOptions {
  /** Most pages one fetch reads. */
  maxPages?: number;
}

export function createJobicyAdapter(http: HttpClient, options: BoardOptions = {}): SourceAdapter {
  const maxPages = options.maxPages ?? 10;
  return {
    provider: 'jobicy',
    kind: 'board',
    attribution: 'Jobicy',

    async fetch() {
      const jobs = new Map<string, RawJob>();
      let cursor: string | null = null;
      for (let page = 0; page < maxPages; page += 1) {
        const url: string = cursor
          ? `${JOBICY_URL}?cursor=${encodeURIComponent(cursor)}`
          : JOBICY_URL;
        const data = await getJson(http, url);
        if (data === null && page === 0) return null;
        const body = parseFeed('jobicy', feed, required('jobicy', url, data));

        for (const j of body.jobs) {
          const industries = (j.jobIndustry ?? []).map((i) => decodeEntities(i));
          jobs.set(j.id, {
            sourceId: j.id,
            title: decodeEntities(j.jobTitle).trim(),
            descriptionHtml: j.jobDescription ?? '',
            // Where applicants may live: "USA", "LATAM,  Canada,  USA".
            locationText: clean(j.jobGeo)?.replace(/\s*,\s*/g, ', ') ?? '',
            remoteHint: true,
            department: clean(industries[0]),
            employmentType: clean((j.jobType ?? []).join(', ')),
            salaryText: null,
            salaryMin: j.salaryMin ?? null,
            salaryMax: j.salaryMax ?? null,
            salaryCurrency: clean(j.salaryCurrency),
            salaryPeriod: periodFrom(j.salaryPeriod),
            applyUrl: j.url,
            postedAt: toIso(j.pubDate),
            workplaceType: 'remote',
            company: {
              name: decodeEntities(j.companyName).trim(),
              website: null,
              logoUrl: clean(j.companyLogo),
            },
            tags: industries,
          });
        }

        cursor = body.hasMore === false ? null : (clean(body.nextCursor) ?? null);
        if (!cursor || body.jobs.length === 0) break;
      }
      return [...jobs.values()];
    },
  };
}
