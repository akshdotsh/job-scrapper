// Pinpoint career site: {slug}.pinpointhq.com/postings.json (shape taken from a live
// response). One call, descriptions included.
// - There is no posting date in the feed, so postedAt is always null.
// - The compensation fields were all null in the captured feed. Their names are real, but the
//   types of filled values (number or string) are not verified, so both are accepted.
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import { isHostLabel, periodFrom, toNumber, workplaceFrom } from './mapping';
import type { RawJob, SourceAdapter } from './types';
import { clean, firstMatch, joinLocations } from './util';

const text = z.string().nullable().optional();
const amount = z.union([z.number(), z.string()]).nullable().optional();

const posting = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  url: z.string(),
  description: text,
  key_responsibilities: text,
  key_responsibilities_header: text,
  skills_knowledge_expertise: text,
  skills_knowledge_expertise_header: text,
  benefits: text,
  benefits_header: text,
  compensation: text,
  compensation_minimum: amount,
  compensation_maximum: amount,
  compensation_currency: text,
  compensation_frequency: text,
  compensation_visible: z.boolean().nullable().optional(),
  employment_type_text: text,
  workplace_type: text,
  job: z
    .object({ department: z.object({ name: text }).nullable().optional() })
    .nullable()
    .optional(),
  location: z.object({ name: text, city: text }).nullable().optional(),
});

const feed = z.object({ data: z.array(posting) });

const DETECT = [/\/\/([A-Za-z0-9-]+)\.pinpointhq\.com/i];
const RESERVED = ['www', 'app', 'api', 'developers', 'help', 'support', 'status'];

type Posting = z.infer<typeof posting>;

function buildDescription(p: Posting): string {
  const sections: [string | null | undefined, string | null | undefined][] = [
    [p.key_responsibilities_header, p.key_responsibilities],
    [p.skills_knowledge_expertise_header, p.skills_knowledge_expertise],
    [p.benefits_header, p.benefits],
  ];
  const parts = [p.description ?? ''];
  for (const [header, body] of sections) {
    if (body?.trim()) parts.push(header ? `<h3>${header}</h3>\n${body}` : body);
  }
  return parts.filter(Boolean).join('\n');
}

export function createPinpointAdapter(http: HttpClient): SourceAdapter {
  return {
    provider: 'pinpoint',
    kind: 'ats',
    attribution: null,

    async fetch(ref) {
      const slug = ref.slug;
      if (!slug) throw new Error('pinpoint source has no slug');
      if (!isHostLabel(slug)) return null;
      const data = await getJson(http, `https://${slug}.pinpointhq.com/postings.json`);
      if (data === null) return null;

      return parseFeed('pinpoint', feed, data).data.map((p): RawJob => {
        const type = workplaceFrom(p.workplace_type);
        // The company chose to hide pay on this posting.
        const paid = p.compensation_visible !== false;
        return {
          sourceId: p.id,
          title: p.title.trim(),
          descriptionHtml: buildDescription(p),
          locationText: joinLocations([p.location?.name, p.location?.city]),
          remoteHint: type === 'remote' ? true : type ? false : null,
          department: clean(p.job?.department?.name),
          employmentType: clean(p.employment_type_text),
          salaryText: paid ? clean(p.compensation) : null,
          salaryMin: paid ? toNumber(p.compensation_minimum) : null,
          salaryMax: paid ? toNumber(p.compensation_maximum) : null,
          salaryCurrency: paid ? clean(p.compensation_currency) : null,
          salaryPeriod: paid ? periodFrom(p.compensation_frequency) : null,
          applyUrl: p.url,
          postedAt: null,
          workplaceType: type,
        };
      });
    },

    detect(urlOrHtml) {
      const slug = firstMatch(urlOrHtml, DETECT, RESERVED);
      return slug ? { slug, url: null } : null;
    },
  };
}
