// Arbeitnow job-board API. Europe-heavy, many descriptions in German. 300 jobs a page,
// newest first, continued with ?page=N while `links.next` is set.
// Pages overlap (page 2 repeated 41 jobs of page 1 in the captured responses), so jobs are
// de-duplicated by slug.
// Terms (from the feed's own `meta.terms`): link back to the site; commercial use needs an
// agreement with Arbeitnow. So applyUrl is the Arbeitnow URL (the feed has no other) and
// attribution is 'Arbeitnow'.
// This is a window on the board, not all of it: only `maxPages` pages are read.
import { z } from 'zod';
import { required } from './details';
import { getJson, parseFeed, type HttpClient } from './http';
import type { BoardOptions } from './jobicy';
import type { RawJob, SourceAdapter } from './types';
import { clean, toIso } from './util';

const job = z.object({
  slug: z.string(),
  company_name: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  remote: z.boolean().nullable().optional(),
  url: z.string(),
  tags: z.array(z.string()).nullable().optional(),
  job_types: z.array(z.string()).nullable().optional(),
  location: z.string().nullable().optional(),
  // Epoch seconds.
  created_at: z.number().nullable().optional(),
});

const feed = z.object({
  data: z.array(job),
  links: z.object({ next: z.string().nullable().optional() }).nullable().optional(),
});

export const ARBEITNOW_URL = 'https://www.arbeitnow.com/api/job-board-api';

export function createArbeitnowAdapter(
  http: HttpClient,
  options: BoardOptions = {},
): SourceAdapter {
  const maxPages = options.maxPages ?? 5;
  return {
    provider: 'arbeitnow',
    kind: 'board',
    attribution: 'Arbeitnow',

    async fetch() {
      const jobs = new Map<string, RawJob>();
      for (let page = 1; page <= maxPages; page += 1) {
        const url = page === 1 ? ARBEITNOW_URL : `${ARBEITNOW_URL}?page=${page}`;
        const data = await getJson(http, url);
        if (data === null && page === 1) return null;
        const body = parseFeed('arbeitnow', feed, required('arbeitnow', url, data));

        for (const j of body.data) {
          if (jobs.has(j.slug)) continue;
          const remote = j.remote ?? null;
          jobs.set(j.slug, {
            sourceId: j.slug,
            title: j.title.trim(),
            descriptionHtml: j.description ?? '',
            locationText: clean(j.location) ?? '',
            remoteHint: remote,
            department: null,
            employmentType: clean((j.job_types ?? []).join(', ')),
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            applyUrl: j.url,
            postedAt: j.created_at != null ? toIso(j.created_at * 1000) : null,
            workplaceType: remote ? 'remote' : null,
            company: { name: j.company_name.trim(), website: null },
            tags: j.tags ?? [],
          });
        }

        if (!body.links?.next || body.data.length === 0) break;
      }
      return [...jobs.values()];
    },
  };
}
