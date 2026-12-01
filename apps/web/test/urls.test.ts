import { describe, expect, it } from 'vitest';
import { parseJobFilters } from '@branchroles/db';
import {
  buildPills,
  filterSummary,
  moreFilterCount,
  salaryFilterLabel,
  searchHeading,
} from '../src/lib/filters';
import {
  buildOutUrl,
  domainOf,
  jobPath,
  parseWebsite,
  pillUrl,
  positionUrl,
  publicIdFromSlug,
  slugify,
} from '../src/lib/urls';

const current = {
  q: 'backend engineer',
  remote: 'remote',
  city: '1277333',
  km: '25',
  page: '3',
  job: 'abc12345',
};

const query = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams);

describe('pillUrl', () => {
  it('sets one filter, keeps the others, and drops page and job', () => {
    const url = pillUrl('/jobs', current, { posted: 'week' });
    expect(url.startsWith('/jobs?')).toBe(true);
    expect(query(url)).toEqual({
      q: 'backend engineer',
      remote: 'remote',
      city: '1277333',
      km: '25',
      posted: 'week',
    });
  });

  it('replaces a filter that is already set', () => {
    expect(query(pillUrl('/jobs', current, { remote: 'hybrid' })).remote).toBe('hybrid');
  });

  it('clears a filter with null and leaves the rest alone', () => {
    const cleared = query(pillUrl('/jobs', current, { remote: null }));
    expect(cleared).toEqual({ q: 'backend engineer', city: '1277333', km: '25' });
    expect(query(pillUrl('/jobs', current, { city: null, km: null }))).toEqual({
      q: 'backend engineer',
      remote: 'remote',
    });
  });

  it('returns the bare path when nothing is left', () => {
    expect(pillUrl('/jobs', { page: '2', job: 'abc12345' })).toBe('/jobs');
    expect(pillUrl('/jobs', { remote: 'remote' }, { remote: null })).toBe('/jobs');
  });

  it('encodes values', () => {
    expect(pillUrl('/jobs', {}, { skill: 'C++ & C#' })).toBe('/jobs?skill=C%2B%2B+%26+C%23');
  });

  it('works for the graph page too', () => {
    expect(pillUrl('/explore', { q: 'go' }, { group: 'company' })).toBe(
      '/explore?q=go&group=company',
    );
  });
});

describe('positionUrl', () => {
  it('moves within one search without touching its filters', () => {
    expect(query(positionUrl('/jobs', current, { page: 2 }))).toEqual({
      q: 'backend engineer',
      remote: 'remote',
      city: '1277333',
      km: '25',
      page: '2',
    });
    expect(query(positionUrl('/jobs', current, { page: 1, job: 'zzz99999' }))).toEqual({
      q: 'backend engineer',
      remote: 'remote',
      city: '1277333',
      km: '25',
      job: 'zzz99999',
    });
  });
});

describe('filter pills', () => {
  it('shows the chosen value on an active pill and links every option', () => {
    const filters = parseJobFilters({ q: 'go', remote: 'hybrid', exp: '3-5', km: '50', page: '4' });
    const pills = buildPills('/jobs', filters);
    expect(pills.remote).toMatchObject({ label: 'Hybrid', active: true, name: 'Remote' });
    expect(pills.posted).toMatchObject({ label: 'Date posted', active: false });
    expect(pills.exp.label).toBe('3 to 5 years');
    expect(pills.km.label).toBe('Within 50 km');
    expect(pills.level.options.map((o) => o.label)).toEqual([
      'Any level',
      'Internship',
      'Entry level',
      'Associate',
      'Mid-senior level',
      'Director',
    ]);
    expect(pills.exp.options.map((o) => o.label).slice(1)).toEqual([
      '0 to 1 years',
      '1 to 3 years',
      '3 to 5 years',
      '5 to 8 years',
      '8+ years',
    ]);

    const any = pills.remote.options[0]!;
    expect(any).toMatchObject({ label: 'Any work type', selected: false });
    expect(query(any.href)).toEqual({ q: 'go', exp: '3-5', km: '50' });
    const onsite = pills.remote.options.find((o) => o.label === 'On-site')!;
    expect(query(onsite.href)).toEqual({ q: 'go', exp: '3-5', km: '50', remote: 'onsite' });
    expect(pills.remote.options.find((o) => o.selected)?.label).toBe('Hybrid');
    // No option link carries the old page number.
    const all = Object.values(pills).flatMap((p) => p.options);
    expect(all.every((o) => !o.href.includes('page='))).toBe(true);
  });

  it('summarises a search for the results header', () => {
    const filters = parseJobFilters({
      q: 'backend engineer',
      posted: 'week',
      remote: 'hybrid',
      city: '1277333',
      km: '25',
      salary_min: '2000000',
      cur: 'INR',
      hires_from: 'IN',
      yc: '1',
      fresh: '1',
    });
    expect(searchHeading(filters, 'Bengaluru')).toBe('Backend engineer in Bengaluru');
    expect(searchHeading({}, null)).toBe('All jobs');
    expect(filterSummary(filters, 'Bengaluru')).toEqual([
      'past week',
      'hybrid',
      'within 25 km',
      '₹20 LPA and up',
      'hires from India',
      'YC only',
      'open under 60 days',
    ]);
    expect(moreFilterCount(filters)).toBe(3);
    expect(salaryFilterLabel(120_000, 'USD')).toBe('$120k and up');
  });
});

describe('job URLs', () => {
  it('builds /job/{company}/{title-slug}-{public_id} and reads the id back', () => {
    const path = jobPath({
      companySlug: 'kestrel-labs',
      title: 'Senior Backend Engineer (Payments) & Platform',
      publicId: 'k3s7r9l2',
    });
    expect(path).toBe('/job/kestrel-labs/senior-backend-engineer-payments-and-platform-k3s7r9l2');
    expect(publicIdFromSlug(path.split('/').pop()!)).toBe('k3s7r9l2');
    expect(publicIdFromSlug('k3s7r9l2')).toBe('k3s7r9l2');
    expect(publicIdFromSlug('title-')).toBeNull();
    expect(publicIdFromSlug('title-a.b')).toBeNull();
  });

  it('slugifies names', () => {
    expect(slugify('Crème Brûlée Labs, Inc.')).toBe('creme-brulee-labs-inc');
    expect(slugify('  R&D  ')).toBe('r-and-d');
    expect(slugify('***')).toBe('');
    expect(jobPath({ companySlug: 'acme', title: '***', publicId: 'abcd1234' })).toBe(
      '/job/acme/job-abcd1234',
    );
  });
});

describe('buildOutUrl', () => {
  it('appends utm_source to a plain URL', () => {
    expect(buildOutUrl('https://boards.example/acme/jobs/123')).toBe(
      'https://boards.example/acme/jobs/123?utm_source=branchroles',
    );
  });

  it('keeps an existing query string exactly as stored', () => {
    expect(buildOutUrl('https://jobs.example/apply?gh_jid=42&name=a%20b&x=1+2')).toBe(
      'https://jobs.example/apply?gh_jid=42&name=a%20b&x=1+2&utm_source=branchroles',
    );
  });

  it('keeps the fragment after the query', () => {
    expect(buildOutUrl('https://jobs.example/apply?id=7#form')).toBe(
      'https://jobs.example/apply?id=7&utm_source=branchroles#form',
    );
  });

  it('replaces a utm_source the posting already had', () => {
    const url = new URL(buildOutUrl('https://jobs.example/a?utm_source=linkedin&id=7')!);
    expect(url.searchParams.getAll('utm_source')).toEqual(['branchroles']);
    expect(url.searchParams.get('id')).toBe('7');
  });

  it('refuses anything that is not http or https', () => {
    expect(buildOutUrl('javascript:alert(1)')).toBeNull();
    expect(buildOutUrl('data:text/html,hi')).toBeNull();
    expect(buildOutUrl('mailto:jobs@example.com')).toBeNull();
    expect(buildOutUrl('/relative/path')).toBeNull();
    expect(buildOutUrl('')).toBeNull();
  });
});

describe('parseWebsite', () => {
  it('accepts http and https, adding https when no scheme is typed', () => {
    expect(parseWebsite('https://www.Example.com/careers')?.toString()).toBe(
      'https://www.example.com/careers',
    );
    expect(parseWebsite('example.com')?.toString()).toBe('https://example.com/');
    expect(domainOf(parseWebsite('https://www.example.com/x')!)).toBe('example.com');
  });

  it('rejects other schemes and things that are not websites', () => {
    expect(parseWebsite('ftp://example.com')).toBeNull();
    expect(parseWebsite('javascript:alert(1)')).toBeNull();
    expect(parseWebsite('file:///etc/passwd')).toBeNull();
    expect(parseWebsite('localhost')).toBeNull();
    expect(parseWebsite('https://user:pw@example.com')).toBeNull();
    expect(parseWebsite('   ')).toBeNull();
  });
});
