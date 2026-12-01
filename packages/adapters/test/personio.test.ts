// Fixtures: real feed for Westwing trimmed to three positions, and two positions from
// Personio's own board (test postings, kept because they carry <salaryInformation> and
// <additionalOffices>, which Westwing's feed does not).
import { describe, expect, it } from 'vitest';
import { createPersonioAdapter, FeedShapeError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://westwing.jobs.personio.de/xml?language=en';

describe('personio', () => {
  const adapter = createPersonioAdapter(fakeHttp([{ url: URL, fixture: 'personio-westwing.xml' }]));

  it('maps the XML fixture to RawJob', async () => {
    const jobs = await adapter.fetchJobs('westwing');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      sourceId: '2879169',
      title: '(Senior) B2B Account Manager - Benelux (m/f/d)',
      locationText: 'Munich Office',
      department: 'Operations',
      employmentType: 'permanent, full-time',
      salaryMin: null,
      applyUrl: 'https://westwing.jobs.personio.de/job/2879169?language=en',
      postedAt: '2026-11-06T13:15:55.000Z',
    });
    expect(jobs[0]?.descriptionHtml).toMatch(/^<h3>JOIN OUR TEAM<\/h3>\n<span/);
    expect(jobs[0]?.descriptionHtml).not.toContain('CDATA');
  });

  it('reads the optional salary and additional offices', async () => {
    const url = 'https://personio.jobs.personio.de/xml?language=en';
    const own = createPersonioAdapter(fakeHttp([{ url, fixture: 'personio-personio.xml' }]));
    const jobs = await own.fetchJobs('personio');
    expect(jobs?.[0]).toMatchObject({
      sourceId: '2908467',
      locationText: 'Munich; Berlin',
      salaryMin: 110000,
      salaryMax: null,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
    });
  });

  it('returns an empty list for a feed with no positions', async () => {
    // Body copied from a live account with nothing open.
    const body = '<?xml version="1.0" encoding="UTF-8"?>\n\n<workzag-jobs>\n\n\n</workzag-jobs>';
    const url = 'https://tado.jobs.personio.de/xml?language=en';
    expect(await createPersonioAdapter(fakeHttp([{ url, body }])).fetchJobs('tado')).toEqual([]);
  });

  it('returns null for an unknown account', async () => {
    expect(await adapter.fetchJobs('no-such-company')).toBeNull();
    expect(await adapter.fetchJobs('not a hostname')).toBeNull();
  });

  it('reads a feed that starts with a byte-order mark and has a single position', async () => {
    // Hand-written minimal body.
    const body = `${String.fromCharCode(0xfeff)}<workzag-jobs><position><id>7</id><name>Solo</name></position></workzag-jobs>`;
    const jobs = await createPersonioAdapter(fakeHttp([{ url: URL, body }])).fetchJobs('westwing');
    expect(jobs?.map((j) => [j.sourceId, j.title])).toEqual([['7', 'Solo']]);
  });

  it.each([
    ['<html><body><h1>Page Not Found</h1></body></html>'],
    ['<?xml version="1.0"?><jobs><job><id>1</id></job></jobs>'],
    ['{"positions":[]}'],
    ['<workzag-jobs><position><name>No id</name></position></workzag-jobs>'],
  ])('throws on a shape it does not recognise: %s', async (body) => {
    const odd = createPersonioAdapter(fakeHttp([{ url: URL, body }]));
    await expect(odd.fetchJobs('westwing')).rejects.toBeInstanceOf(FeedShapeError);
  });

  it.each([
    ['https://westwing.jobs.personio.de/job/2879169', 'westwing'],
    ['<iframe src="https://acme-gmbh.jobs.personio.com/?language=en"></iframe>', 'acme-gmbh'],
    ['https://www.personio.de/careers', null],
    ['https://acme.recruitee.com/', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(adapter.detect(input)).toBe(expected);
  });
});
