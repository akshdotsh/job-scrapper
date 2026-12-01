// Every job from the saved adapter fixtures goes through the normaliser. These are real
// postings, so this is the closest thing to production input the tests see.
import {
  createAshbyAdapter,
  createGreenhouseAdapter,
  createLeverAdapter,
  type AtsAdapter,
  type RawJob,
} from '@branchroles/adapters';
import { fakeHttp } from '@branchroles/adapters/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { CATEGORIES, dedupeKey, normalizeJob, type NormalizedJob } from '../src/index';

const SOURCES: [
  name: string,
  slug: string,
  url: string,
  fixture: string,
  make: typeof createAshbyAdapter,
][] = [
  [
    'figma',
    'figma',
    'https://boards-api.greenhouse.io/v1/boards/figma/jobs?content=true',
    'greenhouse-figma.json',
    createGreenhouseAdapter,
  ],
  [
    'spotify',
    'spotify',
    'https://api.lever.co/v0/postings/spotify?mode=json',
    'lever-spotify.json',
    createLeverAdapter,
  ],
  [
    'linear',
    'linear',
    'https://api.ashbyhq.com/posting-api/job-board/linear?includeCompensation=true',
    'ashby-linear.json',
    createAshbyAdapter,
  ],
  [
    'ramp',
    'ramp',
    'https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true',
    'ashby-ramp.json',
    createAshbyAdapter,
  ],
];

interface Loaded {
  raw: RawJob;
  job: NormalizedJob;
}
const loaded: Record<string, Loaded[]> = {};

beforeAll(async () => {
  for (const [name, slug, url, fixture, make] of SOURCES) {
    const adapter: AtsAdapter = make(fakeHttp([{ url, fixture }]));
    const raws = await adapter.fetchJobs(slug);
    if (!raws) throw new Error(`fixture ${fixture} gave no jobs`);
    loaded[name] = raws.map((raw) => ({ raw, job: normalizeJob(raw) }));
  }
});

const all = () => Object.values(loaded).flat();
const find = (source: string, pick: (l: Loaded) => boolean): NormalizedJob => {
  const hit = loaded[source]?.find(pick);
  if (!hit) throw new Error(`no such job in ${source}`);
  return hit.job;
};

describe('every fixture job', () => {
  it('normalises to a sane shape', () => {
    expect(all().length).toBe(17);
    for (const { raw, job } of all()) {
      expect(job.title).toBe(raw.title.trim());
      expect(job.descriptionText.length).toBeGreaterThan(200);
      expect(job.descriptionHtml).not.toMatch(
        /<script|<style|<img|<iframe|<div|<span|\son\w+=|style=|class=/i,
      );
      expect(job.descriptionHtml).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
      expect(job.descriptionText).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
      expect(job.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(job.countries).toEqual([
        ...new Set(job.locations.map((l) => l.country).filter(Boolean)),
      ]);
      for (const country of [...job.countries, ...job.countryLimit])
        expect(country).toMatch(/^[A-Z]{2}$/);
      if (job.category !== null) expect(CATEGORIES).toContain(job.category);
      expect(['intern', 'junior', 'mid', 'senior', 'lead']).toContain(job.seniority);
      expect(job.techTags.length).toBeLessThanOrEqual(15);
      expect(new Set(job.techTags).size).toBe(job.techTags.length);
      if (job.salaryMin !== null && job.salaryMax !== null) {
        expect(job.salaryMin).toBeLessThanOrEqual(job.salaryMax);
        expect(job.salaryCurrency).toBe('USD');
      }
      if (job.minYears !== null) expect(job.minYears).toBeLessThanOrEqual(15);
      if (job.limitEvidence !== null) expect(job.limitEvidence.length).toBeLessThanOrEqual(200);
      expect(job.unresolved.includes('category')).toBe(job.category === null);
      expect(job.unresolved.includes('remoteScope')).toBe(job.remoteScope === 'unknown');
      expect(job.unresolved).not.toContain('location');
    }
  });

  it('is deterministic', () => {
    for (const { raw, job } of all()) expect(normalizeJob(raw)).toEqual(job);
  });

  it('gives each posting its own content hash', () => {
    expect(new Set(all().map((l) => l.job.contentHash)).size).toBe(17);
  });

  it('leaves at most a few fields to the fallback', () => {
    const open = all().flatMap((l) => l.job.unresolved);
    expect(open.length).toBeLessThanOrEqual(6);
  });
});

describe('greenhouse (Figma)', () => {
  it('places the offices and reads the salary from the pay-transparency text', () => {
    const job = find('figma', (l) => l.raw.title === 'AI Engineer, Internal Tools');
    expect(job).toMatchObject({
      locations: [
        { city: 'San Francisco', country: 'US' },
        { city: 'New York', country: 'US' },
      ],
      countries: ['US'],
      // "…can be held from one of our US hubs or remotely in the United States."
      remoteScope: 'country',
      countryLimit: ['US'],
      category: 'data',
      seniority: 'mid',
      department: 'Business Operations',
      salaryMin: 153000,
      salaryMax: 296000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      minYears: 5,
      maxYears: null,
    });
    expect(job.techTags).toEqual(expect.arrayContaining(['LLMs', 'AWS', 'Salesforce', 'OAuth']));
  });

  it('reads the intern as an intern paid by the hour', () => {
    const job = find('figma', (l) => l.raw.title === 'Data Engineer Intern (2027)');
    expect(job).toMatchObject({
      seniority: 'intern',
      category: 'data',
      salaryMin: 46,
      salaryMax: 46,
      salaryCurrency: 'USD',
      salaryPeriod: 'hour',
    });
    expect(job.techTags).toEqual(expect.arrayContaining(['Python', 'SQL']));
  });

  it('takes the accommodations address off the page and into contactEmails', () => {
    for (const { job } of loaded.figma ?? []) {
      expect(job.contactEmails).toEqual(['accommodations-ext@figma.com']);
      expect(job.descriptionText).toContain('please reach out to [removed]');
    }
  });
});

describe('lever (Spotify)', () => {
  it('uses the country and workplace type the source gives', () => {
    const job = find(
      'spotify',
      (l) => l.raw.countryHint === 'US' && l.raw.workplaceType === 'hybrid',
    );
    expect(job).toMatchObject({
      locations: [{ city: 'New York', country: 'US' }],
      countries: ['US'],
      remoteScope: 'hybrid',
      category: 'sales',
      employmentType: 'Permanent',
    });
  });

  it.each<[string, string[], string]>([
    ['London', ['GB'], 'hybrid'],
    ['Berlin', ['DE'], 'onsite'],
    ['Seoul', ['KR'], 'onsite'],
  ])('%s -> %j, %s', (location, countries, scope) => {
    const job = find('spotify', (l) => l.raw.locationText === location);
    expect(job.countries).toEqual(countries);
    expect(job.remoteScope).toBe(scope);
  });

  it('scopes a remote job to its country', () => {
    const job = find('spotify', (l) => l.raw.title.startsWith('Account Executive - Enterprise'));
    expect(job).toMatchObject({
      countries: ['US'],
      remoteScope: 'country',
      // "The United States base range for this position is $110,392-157,704 plus equity."
      salaryMin: 110392,
      salaryMax: 157704,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      minYears: 5,
    });
  });

  it('keeps the structured salary range', () => {
    const job = find('spotify', (l) => l.raw.salaryMin !== null);
    expect(job).toMatchObject({
      title: 'Accounting Analyst, Content Accounting',
      category: 'finance',
      salaryMin: 75645,
      salaryMax: 94556,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      minYears: 3,
    });
  });

  it('reads seniority from the title and leaves an unmatched title to the fallback', () => {
    const director = find('spotify', (l) => l.raw.title.startsWith('Associate Director'));
    expect(director).toMatchObject({ seniority: 'lead', category: null, minYears: 10 });
    expect(director.unresolved).toEqual(['category']);
    expect(find('spotify', (l) => l.raw.title.startsWith('Associate Artist')).seniority).toBe(
      'junior',
    );
  });
});

describe('ashby (Linear)', () => {
  it('reads "Europe" on a remote job as a region, not a country', () => {
    const job = find('linear', (l) => l.raw.locationText === 'Europe');
    expect(job).toMatchObject({
      locations: [],
      countries: [],
      remoteScope: 'region',
      category: 'engineering',
      seniority: 'senior',
      employmentType: 'FullTime',
      salaryMin: null,
      minYears: 5,
    });
    expect(job.unresolved).not.toContain('location');
    expect(job.techTags).toEqual(
      expect.arrayContaining(['TypeScript', 'React', 'GraphQL', 'PostgreSQL']),
    );
  });

  it('keeps the source country for "North America" and still calls it a region', () => {
    const job = find(
      'linear',
      (l) => l.raw.locationText === 'North America' && l.raw.salaryText !== null,
    );
    expect(job).toMatchObject({
      locations: [{ city: null, country: 'US' }],
      countries: ['US'],
      remoteScope: 'region',
      // No structured salary on this posting: read from "$240K - $320K".
      salaryMin: 240000,
      salaryMax: 320000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      salaryText: '$240K - $320K',
    });
  });

  it('does not turn "open to candidates based in the US and Europe" into a US-only limit', () => {
    for (const { job } of loaded.linear ?? []) {
      expect(job.countryLimit).toEqual([]);
      expect(job.unresolved).toEqual(['limits']);
      expect(job.contactEmails).toEqual(['security@linear.app']);
    }
  });
});

describe('ashby (Ramp)', () => {
  it('keeps the structured salary and the hybrid flag', () => {
    const job = find('ramp', (l) => l.raw.title.includes('Security'));
    expect(job).toMatchObject({
      salaryMin: 211400,
      salaryMax: 290600,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      salaryText: '$211.4K - $290.6K',
      remoteScope: 'hybrid',
      locations: [
        { city: 'New York', country: 'US' },
        { city: null, country: 'CA' },
        { city: 'Miami', country: 'US' },
      ],
      countries: ['US', 'CA'],
      category: 'engineering',
      minYears: 5,
    });
    expect(job.techTags).toEqual(expect.arrayContaining(['AWS', 'Terraform', 'Python']));
    expect(job.unresolved).toEqual([]);
  });

  it('does not mistake "$275B in annualized spend" or a benefit cap for the salary', () => {
    const job = find('ramp', (l) => l.raw.title.includes('Android'));
    expect(job).toMatchObject({ salaryMin: 189000, salaryMax: 330000, minYears: 1 });
    expect(job.techTags).toEqual(expect.arrayContaining(['Android', 'Kotlin']));
  });
});

describe('dedupe across the fixtures', () => {
  it('keeps the two Spotify postings with one title apart by country', () => {
    const same = (loaded.spotify ?? []).filter(
      (l) => l.raw.title === 'Account Executive - Commercial, Spotify Technology',
    );
    expect(same).toHaveLength(2);
    const keys = same.map((l) =>
      dedupeKey({
        companyDomain: 'spotify.com',
        companyName: 'Spotify',
        title: l.job.title,
        primaryCountry: l.job.countries[0] ?? null,
      }),
    );
    expect(keys[0]).not.toBe(keys[1]);
  });
});
