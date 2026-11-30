// Shared test fixtures for the worker: a controllable fake source and a deterministic normaliser.
import { createHash } from 'node:crypto';
import type { RawJob, Registry, SourceAdapter, SourceKind } from '@branchroles/adapters';
import type { NormalizedJob } from '@branchroles/normalizer';

export function rawJob(id: string, overrides: Partial<RawJob> = {}): RawJob {
  return {
    sourceId: id,
    title: `Backend Engineer ${id}`,
    descriptionHtml: `<p>Build services for team ${id}.</p>`,
    locationText: 'Bengaluru, India',
    remoteHint: null,
    department: 'Engineering',
    employmentType: 'Full-time',
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    applyUrl: `https://careers.example.com/jobs/${id}`,
    postedAt: '2026-11-20T10:00:00.000Z',
    ...overrides,
  };
}

export function manyJobs(count: number, prefix = 'j'): RawJob[] {
  return Array.from({ length: count }, (_, i) => rawJob(`${prefix}${i + 1}`));
}

/** What the fake source will answer on its next fetch. */
export type FakeAnswer = RawJob[] | null | Error;

export interface FakeSource extends SourceAdapter {
  answer: FakeAnswer;
  fetches: number;
}

export function fakeSource(
  provider: string,
  kind: SourceKind = 'ats',
  attribution: string | null = null,
): FakeSource {
  const source: FakeSource = {
    provider,
    kind,
    attribution,
    answer: [],
    fetches: 0,
    async fetch() {
      source.fetches += 1;
      if (source.answer instanceof Error) throw source.answer;
      return source.answer;
    },
  };
  return source;
}

export function fakeRegistry(...adapters: SourceAdapter[]): Registry {
  const byProvider = new Map(adapters.map((a) => [a.provider, a]));
  return {
    get: (provider) => byProvider.get(provider),
    all: () => [...byProvider.values()],
    detect: () => null,
  };
}

/**
 * A stand-in for the real normaliser so pipeline tests do not depend on its rules: the hash
 * covers the same inputs (title, description, location, salary) and the location is parsed
 * only for the two strings these tests use.
 */
export async function stubNormalize(raw: RawJob): Promise<NormalizedJob> {
  const text = raw.descriptionHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const emails = [...text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m) =>
    m[0].toLowerCase(),
  );
  const inBengaluru = /bengaluru|bangalore/i.test(raw.locationText);
  const remote = raw.remoteHint === true || /remote/i.test(raw.locationText);
  const contentHash = createHash('sha256')
    .update(
      [raw.title, text, raw.locationText, raw.salaryMin, raw.salaryMax, raw.salaryCurrency].join(
        '\u0001',
      ),
    )
    .digest('hex');
  return {
    title: raw.title,
    descriptionHtml: raw.descriptionHtml,
    descriptionText: text,
    locationText: raw.locationText || null,
    locations: inBengaluru ? [{ city: 'Bengaluru', country: 'IN' }] : [],
    countries: inBengaluru ? ['IN'] : [],
    remoteScope: remote ? 'worldwide' : inBengaluru ? 'onsite' : 'unknown',
    category: 'engineering',
    seniority: 'mid',
    employmentType: raw.employmentType,
    department: raw.department,
    salaryMin: raw.salaryMin,
    salaryMax: raw.salaryMax,
    salaryCurrency: raw.salaryCurrency,
    salaryPeriod: raw.salaryMin !== null || raw.salaryMax !== null ? 'year' : null,
    salaryText: raw.salaryText,
    techTags: [],
    visaSponsorship: null,
    countryLimit: [],
    limitEvidence: null,
    minYears: null,
    maxYears: null,
    contactEmails: emails,
    contentHash,
    unresolved: [],
  };
}
