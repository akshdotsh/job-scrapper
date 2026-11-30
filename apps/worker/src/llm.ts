// The two places the sync side may use an LLM, both optional and both cached:
//   - the normaliser's fallback for fields the rules could not settle (cached by content_hash)
//   - step 5 of the custom careers-page ladder (cached by page hash)
// Budget: roughly one small-model call per new job the rules could not settle.
import { z } from 'zod';
import type { RawJob } from '@branchroles/adapters';
import type { ClaudeClient } from '@branchroles/agent';
import type { PageExtractor } from '@branchroles/crawler';
import { llmCacheGet, llmCacheSet, type Db } from '@branchroles/db';
import {
  CATEGORIES,
  type LlmAnswerCache,
  type LlmFallback,
  type LlmJobAnswer,
} from '@branchroles/normalizer';

const answerSchema = z.object({
  locations: z
    .array(z.object({ city: z.string().nullable(), country: z.string().length(2).nullable() }))
    .optional(),
  remoteScope: z.enum(['worldwide', 'region', 'country', 'hybrid', 'onsite', 'unknown']).optional(),
  category: z.enum(CATEGORIES).optional(),
  visaSponsorship: z.boolean().nullable().optional(),
  countryLimit: z.array(z.string().length(2)).optional(),
  limitEvidence: z.string().nullable().optional(),
  minYears: z.number().int().min(0).max(40).nullable().optional(),
  maxYears: z.number().int().min(0).max(40).nullable().optional(),
});

const NORMALISE_SYSTEM = `You classify job postings for a job board. You are given a job title, its location text, an excerpt of the description, and a list of fields that simple rules could not decide.

Answer only the fields listed as unresolved, and only when the text supports the answer. Leave a field out when the text does not settle it: a missing answer is better than a guess.

Fields:
- locations: places the job can be done from, each as a city (or null) and an ISO 3166-1 alpha-2 country code (or null). Regions such as EMEA are not countries: leave them out.
- remoteScope: worldwide (remote from anywhere), region (remote within a region such as Europe), country (remote within named countries), hybrid, onsite, or unknown.
- category: one of ${CATEGORIES.join(', ')}.
- limits: visaSponsorship (true when sponsorship is offered, false when the posting says it is not), countryLimit (ISO codes the posting restricts hiring to), and limitEvidence (the sentence you relied on, quoted exactly).
- years: minYears and maxYears of overall professional experience the posting asks for.`;

export function claudeNormaliseFallback(claude: ClaudeClient): LlmFallback {
  return {
    async classify(question): Promise<LlmJobAnswer> {
      return claude.structured({
        tier: 'fast',
        system: NORMALISE_SYSTEM,
        user: JSON.stringify(question),
        schema: answerSchema,
        maxTokens: 1024,
      });
    },
  };
}

export function dbLlmAnswerCache(db: Db): LlmAnswerCache {
  return {
    get: (contentHash) => llmCacheGet<LlmJobAnswer>(db, 'normalise', contentHash),
    set: (contentHash, answer) => llmCacheSet(db, 'normalise', contentHash, answer),
  };
}

const extractedJobs = z.object({
  jobs: z.array(
    z.object({
      title: z.string().min(1),
      url: z.string().nullable(),
      location: z.string().nullable(),
      department: z.string().nullable(),
      employmentType: z.string().nullable(),
      description: z.string().nullable(),
    }),
  ),
});

const EXTRACT_SYSTEM = `You read a company's careers page, given as markdown, and list the job openings on it.

Return only openings that are actually on the page, with the title exactly as written and the link to the posting when the page gives one. Do not invent openings, links, locations or descriptions. A page with no openings returns an empty list. Navigation links, blog posts, team pages and benefit descriptions are not job openings.`;

/** Step 5 of the ladder. An unchanged page (same hash) costs nothing. */
export function claudePageExtractor(claude: ClaudeClient, db: Db): PageExtractor {
  return {
    async extract({ url, markdown, pageHash }): Promise<RawJob[]> {
      const cached = await llmCacheGet<RawJob[]>(db, 'extract', pageHash);
      if (cached) return cached;

      const answer = await claude.structured({
        tier: 'fast',
        system: EXTRACT_SYSTEM,
        user: `Page URL: ${url}\n\n${markdown.slice(0, 60_000)}`,
        schema: extractedJobs,
        maxTokens: 8000,
      });
      const jobs: RawJob[] = [];
      for (const item of answer.jobs) {
        let applyUrl: string;
        try {
          applyUrl = new URL(item.url ?? url, url).toString();
        } catch {
          continue;
        }
        if (!applyUrl.startsWith('http')) continue;
        jobs.push({
          sourceId: item.url ? applyUrl : `${applyUrl}#${item.title}`,
          title: item.title.trim(),
          descriptionHtml: item.description ? `<p>${escapeHtml(item.description)}</p>` : '',
          locationText: item.location ?? '',
          remoteHint: null,
          department: item.department,
          employmentType: item.employmentType,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          applyUrl,
          postedAt: null,
        });
      }
      await llmCacheSet(db, 'extract', pageHash, jobs);
      return jobs;
    },
  };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
