// Breezy HR career site (not documented for outside use, shape taken from live responses).
// - {company}.breezy.hr/json is the list its own job widget reads. It has no description.
// - The description is read from the schema.org JobPosting block (JSON-LD) on each posting
//   page, which costs one GET per posting. A posting that has gone redirects to the board
//   home, where there is no such block, so it fails the fetch instead of shortening the list.
// A list that cannot be read in full fails as a whole.
import { z } from 'zod';
import { mapDetails, POLITE_DELAY_MS, required, type DetailOptions } from './details';
import { FeedShapeError, getJson, getText, parseFeed, type HttpClient } from './http';
import { isHostLabel } from './mapping';
import type { RawJob, SourceAdapter } from './types';
import { clean, firstMatch, joinLocations, toIso } from './util';

const text = z.string().nullable().optional();

const place = z
  .object({
    name: text,
    is_remote: z.boolean().nullable().optional(),
    country: z.object({ id: text, name: text }).nullable().optional(),
  })
  .nullable()
  .optional();

const posting = z.object({
  id: z.string(),
  friendly_id: z.string(),
  name: z.string(),
  url: z.string(),
  published_date: text,
  type: z.object({ name: text }).nullable().optional(),
  location: place,
  locations: z.array(place).nullable().optional(),
  department: text,
  salary: text,
});

const list = z.array(posting);

const jobPosting = z.object({ description: z.string() });

const JSON_LD = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

const DETECT = [/\/\/([A-Za-z0-9-]+)\.breezy\.hr/i];
const RESERVED = ['www', 'app', 'api', 'developer', 'help', 'jobs', 'gallery-cdn', 'attachments'];

function descriptionFrom(html: string, url: string): string {
  for (const match of html.matchAll(JSON_LD)) {
    let block: unknown;
    try {
      block = JSON.parse(match[1] ?? '') as unknown;
    } catch {
      continue;
    }
    if (typeof block === 'object' && block !== null && '@type' in block) {
      if (block['@type'] === 'JobPosting')
        return parseFeed('breezy', jobPosting, block).description;
    }
  }
  throw new FeedShapeError('breezy', `no JobPosting block on ${url}`);
}

export function createBreezyAdapter(http: HttpClient, options: DetailOptions = {}): SourceAdapter {
  return {
    provider: 'breezy',
    kind: 'ats',
    attribution: null,

    async fetch(ref) {
      const slug = ref.slug;
      if (!slug) throw new Error('breezy source has no slug');
      if (!isHostLabel(slug)) return null;
      const host = `https://${slug}.breezy.hr`;
      const data = await getJson(http, `${host}/json`);
      if (data === null) return null;
      const postings = parseFeed('breezy', list, data);

      return mapDetails(
        'breezy',
        postings,
        options,
        POLITE_DELAY_MS,
        async (p): Promise<RawJob> => {
          // Built from the slug, not taken from the feed, so requests stay on the board's host.
          const url = `${host}/p/${encodeURIComponent(p.friendly_id)}`;
          const html = required('breezy', url, await getText(http, url));
          const places = p.locations?.length ? p.locations : [p.location];
          const remote = p.location?.is_remote ?? null;
          return {
            sourceId: p.id,
            title: p.name.trim(),
            descriptionHtml: descriptionFrom(html, url),
            locationText: joinLocations(places.map((l) => l?.name)),
            remoteHint: remote,
            department: clean(p.department),
            employmentType: clean(p.type?.name),
            // Free text as typed: "$125,000 – $170,000 / year".
            salaryText: clean(p.salary),
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            applyUrl: p.url,
            postedAt: toIso(p.published_date),
            workplaceType: remote ? 'remote' : null,
            countryHint: clean(p.location?.country?.id) ?? clean(p.location?.country?.name),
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
