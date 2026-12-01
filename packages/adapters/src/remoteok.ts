// Remote OK public API. One call returns about the latest 100 jobs; the first array element
// is a legal notice, not a job.
// Terms (from that notice): link back to the URL on Remote OK and name Remote OK as the
// source. So applyUrl is the Remote OK job URL and attribution is 'Remote OK'. Remote OK's own
// logo is a trademark and must not be shown. The feed is reported delayed by 24 hours.
// The feed has no currency or pay period; Remote OK shows salaries as US dollars per year.
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import type { RawJob, SourceAdapter } from './types';
import { clean, decodeEntities, toIso } from './util';

const text = z.string().nullable().optional();

const job = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  position: z.string(),
  company: z.string(),
  company_logo: text,
  description: text,
  location: text,
  tags: z.array(z.string()).nullable().optional(),
  date: text,
  epoch: z.number().nullable().optional(),
  url: z.string(),
  salary_min: z.number().nullable().optional(),
  salary_max: z.number().nullable().optional(),
});

const feed = z.array(z.record(z.string(), z.unknown()));

export const REMOTEOK_URL = 'https://remoteok.com/api';

// The live feed is double-encoded: an en dash arrives as the three characters U+00E2 U+0080
// U+0093 (its UTF-8 bytes read as Latin-1). 95 of 100 captured descriptions had this. Each such
// run is turned back into the character it stands for; anything that is not valid UTF-8 stays.
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** How many continuation bytes follow this UTF-8 lead byte; 0 when it is not one. */
function continuationCount(code: number): number {
  if (code >= 0xc2 && code <= 0xdf) return 1;
  if (code >= 0xe0 && code <= 0xef) return 2;
  if (code >= 0xf0 && code <= 0xf4) return 3;
  return 0;
}

export function repairMojibake(input: string): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const extra = continuationCount(input.charCodeAt(i));
    const bytes = Array.from({ length: extra + 1 }, (_, k) => input.charCodeAt(i + k));
    if (extra > 0 && bytes.slice(1).every((b) => b >= 0x80 && b <= 0xbf)) {
      try {
        out += utf8.decode(Uint8Array.from(bytes));
        i += bytes.length;
        continue;
      } catch {
        // Not UTF-8 after all: keep the characters as they are.
      }
    }
    out += input.charAt(i);
    i += 1;
  }
  return out;
}

export function createRemoteOkAdapter(http: HttpClient): SourceAdapter {
  return {
    provider: 'remoteok',
    kind: 'board',
    attribution: 'Remote OK',

    async fetch() {
      const data = await getJson(http, REMOTEOK_URL);
      if (data === null) return null;
      return parseFeed('remoteok', feed, data)
        .filter((entry) => !('legal' in entry && !('id' in entry)))
        .map((entry): RawJob => {
          const j = parseFeed('remoteok', job, entry);
          // 0 means "not given".
          const min = j.salary_min || null;
          const max = j.salary_max || null;
          const paid = min !== null || max !== null;
          const location = clean(j.location) ?? '';
          return {
            sourceId: j.id,
            title: decodeEntities(repairMojibake(j.position)).trim(),
            descriptionHtml: repairMojibake(j.description ?? ''),
            locationText: location,
            // Every job on this board is remote; `location` is where applicants may live.
            remoteHint: true,
            department: null,
            employmentType: null,
            salaryText: null,
            salaryMin: min,
            salaryMax: max,
            salaryCurrency: paid ? 'USD' : null,
            salaryPeriod: paid ? 'year' : null,
            applyUrl: j.url,
            postedAt: toIso(j.date) ?? (j.epoch != null ? toIso(j.epoch * 1000) : null),
            workplaceType: 'remote',
            company: {
              name: decodeEntities(repairMojibake(j.company)).trim(),
              website: null,
              logoUrl: clean(j.company_logo),
            },
            tags: j.tags ?? [],
          };
        });
    },
  };
}
