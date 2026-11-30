import { describe, expect, it } from 'vitest';
import { applicationFormUrl, detectPlatform } from '../../src/apply/index';

describe('detectPlatform', () => {
  it.each([
    ['https://boards.greenhouse.io/figma/jobs/5426468004?gh_jid=5426468004', 'greenhouse'],
    ['https://job-boards.greenhouse.io/acme/jobs/4000001', 'greenhouse'],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/4000001', 'greenhouse'],
    ['https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555', 'lever'],
    ['https://jobs.eu.lever.co/acme/11111111-2222-3333-4444-555555555555', 'lever'],
    ['https://jobs.ashbyhq.com/acme/99999999-aaaa-bbbb-cccc-dddddddddddd', 'ashby'],
    ['https://apply.workable.com/acme/j/ABCDEF1234/', 'workable'],
    ['https://JOBS.LEVER.CO/acme/1', 'lever'],
  ])('%s -> %s', (url, platform) => {
    expect(detectPlatform(url)).toBe(platform);
  });

  it.each([
    'https://careers.acme.example/jobs/42',
    'https://www.figma.com/careers/job/?gh_jid=5426468004',
    'https://greenhouse.io/',
    'https://jobs.lever.co.evil.example/acme/1',
    'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/123',
    'mailto:jobs@acme.example',
    'not a url',
    '',
  ])('%s is unsupported', (url) => {
    expect(detectPlatform(url)).toBeNull();
    expect(applicationFormUrl(url)).toBeNull();
  });
});

describe('applicationFormUrl', () => {
  it('keeps a Greenhouse posting URL: the form is on the posting', () => {
    const url = 'https://boards.greenhouse.io/figma/jobs/5426468004?gh_jid=5426468004';
    expect(applicationFormUrl(url)).toBe(url);
  });

  it('appends /apply for Lever', () => {
    expect(applicationFormUrl('https://jobs.lever.co/acme/1111-2222')).toBe(
      'https://jobs.lever.co/acme/1111-2222/apply',
    );
    expect(applicationFormUrl('https://jobs.lever.co/acme/1111-2222/')).toBe(
      'https://jobs.lever.co/acme/1111-2222/apply',
    );
  });

  it('keeps the query string and drops the fragment', () => {
    expect(applicationFormUrl('https://jobs.lever.co/acme/1111-2222?lever-source=board#top')).toBe(
      'https://jobs.lever.co/acme/1111-2222/apply?lever-source=board',
    );
  });

  it('appends /apply/ for Workable', () => {
    expect(applicationFormUrl('https://apply.workable.com/acme/j/ABCDEF1234/')).toBe(
      'https://apply.workable.com/acme/j/ABCDEF1234/apply/',
    );
    expect(applicationFormUrl('https://apply.workable.com/acme/j/ABCDEF1234')).toBe(
      'https://apply.workable.com/acme/j/ABCDEF1234/apply/',
    );
  });

  it('appends /application for Ashby', () => {
    expect(applicationFormUrl('https://jobs.ashbyhq.com/acme/9999-aaaa')).toBe(
      'https://jobs.ashbyhq.com/acme/9999-aaaa/application',
    );
  });

  it('does not append twice', () => {
    expect(applicationFormUrl('https://jobs.lever.co/acme/1111-2222/apply')).toBe(
      'https://jobs.lever.co/acme/1111-2222/apply',
    );
    expect(applicationFormUrl('https://apply.workable.com/acme/j/ABCDEF1234/apply/')).toBe(
      'https://apply.workable.com/acme/j/ABCDEF1234/apply/',
    );
    expect(applicationFormUrl('https://jobs.ashbyhq.com/acme/9999-aaaa/application')).toBe(
      'https://jobs.ashbyhq.com/acme/9999-aaaa/application',
    );
  });
});
