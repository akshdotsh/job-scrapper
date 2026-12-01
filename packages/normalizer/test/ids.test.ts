import { describe, expect, it } from 'vitest';
import {
  companyDomainFromUrl,
  dedupeKey,
  normalizeJob,
  normalizeTitleForDedupe,
  publicId,
  slugify,
  sourceRank,
} from '../src/index';
import { rawJob } from './helpers';

describe('contentHash', () => {
  const base = rawJob({
    title: 'Backend Engineer',
    descriptionHtml: '<p>Build services.</p>',
    locationText: 'Berlin, Germany',
    salaryText: '€70k - €90k',
  });
  const hash = normalizeJob(base).contentHash;

  it('is a sha256 hex string, stable across runs for the same input', () => {
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(normalizeJob({ ...base }).contentHash).toBe(hash);
    expect(normalizeJob(structuredClone(base)).contentHash).toBe(hash);
  });

  it('ignores markup that does not change what a visitor reads', () => {
    const restyled = {
      ...base,
      descriptionHtml: '<div class="x"><p style="a:b">Build services.</p></div>',
    };
    expect(normalizeJob(restyled).contentHash).toBe(hash);
  });

  it.each([
    ['title', { title: 'Backend Engineer II' }],
    ['description', { descriptionHtml: '<p>Build services and tools.</p>' }],
    ['location', { locationText: 'Munich, Germany' }],
    ['salary text', { salaryText: '€75k - €90k' }],
    ['structured salary', { salaryMin: 70000, salaryMax: 95000, salaryCurrency: 'EUR' }],
    ['salary period', { salaryText: '€70k - €90k per month' }],
  ])('changes when the %s changes', (_field, change) => {
    expect(normalizeJob({ ...base, ...change }).contentHash).not.toBe(hash);
  });

  it('does not change with fields outside the hash', () => {
    const other = {
      ...base,
      sourceId: 'other',
      applyUrl: 'https://x.example/2',
      postedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(normalizeJob(other).contentHash).toBe(hash);
  });
});

describe('dedupeKey', () => {
  const acme = { companyDomain: 'acme.com', companyName: 'Acme', primaryCountry: 'DE' };
  const key = dedupeKey({ ...acme, title: 'Senior Backend Engineer' });

  it.each([
    'Senior Backend Engineer',
    'senior backend engineer',
    'Senior Backend Engineer (m/f/d)',
    'Senior Backend Engineer (f/m/x)',
    'Senior Backend Engineer (m/w/d)',
    'Senior Backend Engineer (all genders)',
    'Senior Backend Engineer m/f/d',
    'Senior Backend Engineer - Remote',
    'Senior Backend Engineer (Remote)',
    'Senior Backend Engineer (Berlin)',
    'Senior Backend Engineer, Berlin',
    'Senior Backend Engineer - Berlin, Germany',
    'Senior Backend Engineer (m/f/d) - Remote, Germany',
    'Senior Backend Engineer | Remote - EMEA',
    'Sr. Backend Engineer',
    'Senior Backend-Engineer',
    '  Senior   Backend Engineer.  ',
  ])('"%s" is the same job', (title) => {
    expect(dedupeKey({ ...acme, title })).toBe(key);
  });

  it.each([
    ['another title', { title: 'Senior Frontend Engineer' }],
    ['another level', { title: 'Backend Engineer' }],
    ['a team after the comma is part of the title', { title: 'Senior Backend Engineer, Payments' }],
    ['another company', { title: 'Senior Backend Engineer', companyDomain: 'other.com' }],
    ['another country', { title: 'Senior Backend Engineer', primaryCountry: 'US' }],
    ['no country', { title: 'Senior Backend Engineer', primaryCountry: null }],
  ])('differs for %s', (_name, change) => {
    expect(dedupeKey({ ...acme, ...change })).not.toBe(key);
  });

  it('is a sha256 hex string', () => {
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('normalises the domain', () => {
    expect(
      dedupeKey({ ...acme, companyDomain: 'WWW.Acme.com', title: 'Senior Backend Engineer' }),
    ).toBe(key);
  });

  it('falls back to the normalised company name when there is no domain', () => {
    const byName = (companyName: string) =>
      dedupeKey({ companyDomain: null, companyName, title: 'Designer', primaryCountry: 'IN' });
    expect(byName('Acme Inc.')).toBe(byName('ACME'));
    expect(byName('Acme, LLC')).toBe(byName('acme'));
    expect(byName('Acme Pvt. Ltd.')).toBe(byName('Acme'));
    expect(byName('Acme')).not.toBe(byName('Apex'));
  });

  it('keeps words that only look like a place suffix', () => {
    expect(normalizeTitleForDedupe('Account Executive, Enterprise')).toBe(
      'account executive enterprise',
    );
    expect(normalizeTitleForDedupe('Data Engineer Intern (2027)')).toBe(
      'data engineer intern 2027',
    );
    expect(normalizeTitleForDedupe('Software Engineer, Security, Cloud')).toBe(
      'software engineer security cloud',
    );
    expect(normalizeTitleForDedupe('C++ / C# Developer')).toBe('c++ c# developer');
    expect(normalizeTitleForDedupe('Associate Partnerships Manager, South Korea')).toBe(
      'associate partnerships manager',
    );
  });
});

describe('sourceRank', () => {
  it('ranks the company ATS first, then the careers page, then job boards', () => {
    expect([sourceRank('ats'), sourceRank('custom'), sourceRank('board')]).toEqual([0, 1, 2]);
    const kinds = ['board', 'ats', 'custom'] as const;
    expect([...kinds].sort((a, b) => sourceRank(a) - sourceRank(b))).toEqual([
      'ats',
      'custom',
      'board',
    ]);
  });
});

describe('publicId', () => {
  it('is 12 lower-case alphanumeric characters and stable', () => {
    const id = publicId(42, '5426468004');
    expect(id).toMatch(/^[a-z0-9]{12}$/);
    expect(publicId(42, '5426468004')).toBe(id);
  });

  it('differs by source and by job id', () => {
    const ids = new Set<string>();
    for (let source = 1; source <= 20; source += 1) {
      for (let job = 0; job < 200; job += 1) ids.add(publicId(source, `job-${job}`));
    }
    expect(ids.size).toBe(4000);
    expect(publicId(1, '23')).not.toBe(publicId(12, '3'));
  });
});

describe('slugify', () => {
  it.each([
    ['Senior Backend Engineer', 'senior-backend-engineer'],
    ['  Account Executive, Enterprise  ', 'account-executive-enterprise'],
    [
      'Artist & Label Partnerships Manager - GSA (15-month fixed-term)',
      'artist-and-label-partnerships-manager-gsa-15-month-fixed-term',
    ],
    ['Développeur·se Full-Stack (H/F)', 'developpeur-se-full-stack-h-f'],
    ['Straße Müller GmbH', 'strasse-muller-gmbh'],
    ['Łódź Ørsted', 'lodz-orsted'],
    ['C++ / C# Developer', 'cpp-csharp-developer'],
    ['.NET Engineer', 'dotnet-engineer'],
    ["McDonald's", 'mcdonalds'],
    ['日本語', ''],
    ['', ''],
  ])('%s -> %s', (text, slug) => {
    expect(slugify(text)).toBe(slug);
  });

  it('caps the slug at 80 characters without a trailing hyphen', () => {
    const slug = slugify('Senior Staff Principal Distinguished '.repeat(6));
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slugify('a'.repeat(200))).toHaveLength(80);
  });
});

describe('companyDomainFromUrl', () => {
  it.each<[string | null, string | null]>([
    ['https://www.acme.com/careers?x=1', 'acme.com'],
    ['http://Acme.COM', 'acme.com'],
    ['acme.com/jobs', 'acme.com'],
    ['www.acme.co.uk', 'acme.co.uk'],
    ['https://careers.acme.io/', 'careers.acme.io'],
    ['https://acme.com:8443/x', 'acme.com'],
    ['  https://acme.in  ', 'acme.in'],
    ['mailto:jobs@acme.com', null],
    ['not a url', null],
    ['localhost', null],
    ['', null],
    [null, null],
  ])('%s -> %s', (url, domain) => {
    expect(companyDomainFromUrl(url)).toBe(domain);
  });
});
