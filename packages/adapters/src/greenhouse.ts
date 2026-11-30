// Greenhouse Job Board API. One call returns every job with its description.
// https://developers.greenhouse.io/job-board.html
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import type { AtsAdapter, RawJob } from './types';
import { clean, decodeEntities, firstMatch, remoteHintFrom, toIso } from './util';

const payRange = z.object({
  min_cents: z.number().nullable().optional(),
  max_cents: z.number().nullable().optional(),
  currency_type: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
});

const job = z.object({
  id: z.number(),
  title: z.string(),
  absolute_url: z.string(),
  location: z.object({ name: z.string().nullable() }).nullable().optional(),
  content: z.string().nullable().optional(),
  departments: z
    .array(z.object({ name: z.string() }))
    .nullable()
    .optional(),
  offices: z
    .array(z.object({ name: z.string().nullable() }))
    .nullable()
    .optional(),
  first_published: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  pay_input_ranges: z.array(payRange).nullable().optional(),
});

const feed = z.object({ jobs: z.array(job) });

const DETECT = [
  /greenhouse\.io\/embed\/job_board(?:\/js)?\?(?:[^"'\s>]*&(?:amp;)?)?for=([A-Za-z0-9_-]+)/i,
  /(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([A-Za-z0-9_-]+)/i,
  /boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_-]+)/i,
];

export function createGreenhouseAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'greenhouse',

    async fetchJobs(slug) {
      const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
      const data = await getJson(http, url);
      if (data === null) return null;
      return parseFeed('greenhouse', feed, data).jobs.map((j): RawJob => {
        const location = clean(j.location?.name) ?? '';
        const pay = j.pay_input_ranges?.find((p) => p.min_cents != null || p.max_cents != null);
        return {
          sourceId: String(j.id),
          title: j.title.trim(),
          descriptionHtml: decodeEntities(j.content ?? ''),
          locationText: location,
          remoteHint: remoteHintFrom(location, j.title),
          department: clean(j.departments?.[0]?.name),
          employmentType: null,
          salaryText: null,
          salaryMin: pay?.min_cents != null ? pay.min_cents / 100 : null,
          salaryMax: pay?.max_cents != null ? pay.max_cents / 100 : null,
          salaryCurrency: pay ? clean(pay.currency_type) : null,
          applyUrl: j.absolute_url,
          postedAt: toIso(j.first_published ?? j.updated_at),
        };
      });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT, ['embed', 'v1']);
    },
  };
}
