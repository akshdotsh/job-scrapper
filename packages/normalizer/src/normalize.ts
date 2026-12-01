// Raw job in, common shape out. Rules decide what they can; the LLM is asked only about the
// fields left in `unresolved` (docs/GUIDE.md "Normalisation").
import type { RawJob } from '@branchroles/adapters';
import { categoryFromTitle, seniorityFromTitle } from './classify';
import { contentHash } from './ids';
import { detectLimits, MAX_EVIDENCE } from './limits';
import { distinctCountries, parseLocation } from './location';
import { decideRemoteScope } from './remote';
import { resolveSalary } from './salary';
import { sanitizeDescription } from './sanitize';
import { extractTechTags } from './tech';
import {
  CATEGORIES,
  type Category,
  type LlmAnswerCache,
  type LlmFallback,
  type LlmJobAnswer,
  type NormalizedJob,
  type ParsedLocation,
  type RemoteScope,
  type UnresolvedField,
} from './types';
import { parseYears } from './years';

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed : null;
}

/** Pure, synchronous, rules only. */
export function normalizeJob(raw: RawJob): NormalizedJob {
  const title = clean(raw.title) ?? '';
  const locationText = clean(raw.locationText);
  const description = sanitizeDescription(raw.descriptionHtml ?? '');
  const unresolved: UnresolvedField[] = [];

  const loc = parseLocation(locationText, raw.countryHint);
  if (loc.unresolved) unresolved.push('location');

  const seniority = seniorityFromTitle(title);
  const salary = resolveSalary(raw, description.text, loc.countries, seniority === 'intern');

  const limits = detectLimits([title, locationText, description.text], loc.countries);

  const remote = decideRemoteScope({ ...raw, title }, loc, description.text);
  let remoteScope = remote.scope;
  // "Remote" with no place reads as worldwide, unless the text limits it to named countries.
  const statedWorldwide = loc.segments.some((s) => s.worldwide);
  if (remoteScope === 'worldwide' && !statedWorldwide && limits.countryLimit.length > 0) {
    remoteScope = 'country';
  }
  if (remote.unresolved) unresolved.push('remoteScope');

  const category = categoryFromTitle(title);
  if (category === null) unresolved.push('category');
  if (limits.unresolved) unresolved.push('limits');

  const years = parseYears(description.text);
  if (years.unresolved) unresolved.push('years');

  return {
    title,
    descriptionHtml: description.html,
    descriptionText: description.text,
    locationText,
    locations: loc.locations,
    countries: loc.countries,
    remoteScope,
    category,
    seniority,
    employmentType: clean(raw.employmentType),
    department: clean(raw.department),
    salaryMin: salary.min,
    salaryMax: salary.max,
    salaryCurrency: salary.currency,
    salaryPeriod: salary.period,
    salaryText: salary.text,
    techTags: extractTechTags(title, description.text, raw.tags ?? []),
    visaSponsorship: limits.visaSponsorship,
    countryLimit: limits.countryLimit,
    limitEvidence: limits.limitEvidence,
    minYears: years.minYears,
    maxYears: years.maxYears,
    contactEmails: description.contactEmails,
    contentHash: contentHash({
      title,
      descriptionText: description.text,
      locationText,
      salaryMin: salary.min,
      salaryMax: salary.max,
      salaryCurrency: salary.currency,
      salaryPeriod: salary.period,
      salaryText: salary.text,
    }),
    unresolved,
  };
}

/** The default fallback: answers nothing, so the rules' output stands. */
export const noopLlmFallback: LlmFallback = {
  async classify(): Promise<LlmJobAnswer> {
    return {};
  },
};

export interface FallbackOptions {
  llm?: LlmFallback;
  cache?: LlmAnswerCache;
  /**
   * Called when the fallback or its cache throws. The rules' result is returned either way:
   * a failing LLM must not stop a sync.
   */
  onError?: (error: unknown) => void;
}

const REMOTE_SCOPES: RemoteScope[] = [
  'worldwide',
  'region',
  'country',
  'hybrid',
  'onsite',
  'unknown',
];
export const EXCERPT_LENGTH = 1500;

function isoCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z]{2}$/.test(value.trim())
    ? value.trim().toUpperCase()
    : null;
}

function yearCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 50
    ? Math.round(value)
    : null;
}

function answeredLocations(value: unknown): ParsedLocation[] {
  if (!Array.isArray(value)) return [];
  const out: ParsedLocation[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { city, country } = item as { city?: unknown; country?: unknown };
    const loc: ParsedLocation = {
      city: typeof city === 'string' && city.trim() ? city.trim() : null,
      country: isoCode(country),
    };
    if (loc.city || loc.country) out.push(loc);
  }
  return out;
}

/**
 * Fills the unresolved fields from an LLM answer. Rules win wherever they decided: a field
 * that is not in `unresolved`, or that the rules already filled, is never overwritten.
 * The answer is checked again here because it comes from outside.
 */
export function mergeLlmAnswer(job: NormalizedJob, answer: LlmJobAnswer): NormalizedJob {
  const merged: NormalizedJob = { ...job, locations: [...job.locations] };
  const still: UnresolvedField[] = [];

  for (const field of job.unresolved) {
    let settled = false;
    if (field === 'location') {
      const seen = new Set(
        merged.locations.map((l) => `${l.city?.toLowerCase() ?? ''}|${l.country ?? ''}`),
      );
      for (const loc of answeredLocations(answer.locations)) {
        const key = `${loc.city?.toLowerCase() ?? ''}|${loc.country ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.locations.push(loc);
        settled = true;
      }
      merged.countries = distinctCountries(merged.locations);
    } else if (field === 'remoteScope') {
      const scope = answer.remoteScope;
      if (
        merged.remoteScope === 'unknown' &&
        scope &&
        scope !== 'unknown' &&
        REMOTE_SCOPES.includes(scope)
      ) {
        merged.remoteScope = scope;
        settled = true;
      }
    } else if (field === 'category') {
      const category = answer.category;
      if (
        merged.category === null &&
        category &&
        (CATEGORIES as readonly string[]).includes(category)
      ) {
        merged.category = category as Category;
        settled = true;
      }
    } else if (field === 'limits') {
      if (merged.visaSponsorship === null && typeof answer.visaSponsorship === 'boolean') {
        merged.visaSponsorship = answer.visaSponsorship;
        settled = true;
      }
      if (merged.countryLimit.length === 0 && Array.isArray(answer.countryLimit)) {
        const codes = [
          ...new Set(answer.countryLimit.map(isoCode).filter((c): c is string => !!c)),
        ];
        if (codes.length > 0) {
          merged.countryLimit = codes;
          settled = true;
        }
      }
      if (settled && merged.limitEvidence === null && typeof answer.limitEvidence === 'string') {
        merged.limitEvidence = answer.limitEvidence.trim().slice(0, MAX_EVIDENCE) || null;
      }
    } else if (field === 'years') {
      const min = yearCount(answer.minYears);
      const max = yearCount(answer.maxYears);
      if (merged.minYears === null && merged.maxYears === null && (min !== null || max !== null)) {
        if (min === null || max === null || min <= max) {
          merged.minYears = min;
          merged.maxYears = max;
          settled = true;
        }
      }
    }
    if (!settled) still.push(field);
  }

  merged.unresolved = still;
  return merged;
}

/**
 * Rules first; then, only when something is unresolved, the cached answer for this content
 * hash or one call to the LLM. A cache hit never calls the LLM.
 */
export async function normalizeJobWithFallback(
  raw: RawJob,
  options: FallbackOptions = {},
): Promise<NormalizedJob> {
  const job = normalizeJob(raw);
  if (job.unresolved.length === 0) return job;

  const llm = options.llm ?? noopLlmFallback;
  try {
    let answer = await options.cache?.get(job.contentHash);
    if (answer === undefined || answer === null) {
      answer = await llm.classify({
        title: job.title,
        locationText: job.locationText,
        excerpt: job.descriptionText.slice(0, EXCERPT_LENGTH),
        unresolved: [...job.unresolved],
      });
      // The no-op's empty answer is not cached: it would hide the job from a real LLM later.
      if (llm !== noopLlmFallback) await options.cache?.set(job.contentHash, answer);
    }
    return mergeLlmAnswer(job, answer ?? {});
  } catch (error) {
    options.onError?.(error);
    return job;
  }
}
