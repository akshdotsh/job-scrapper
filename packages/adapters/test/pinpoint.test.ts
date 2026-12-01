// Fixture: real response from Pinpoint's own career site (three postings, untrimmed).
import { describe, expect, it } from 'vitest';
import { createPinpointAdapter, FeedShapeError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://workwithus.pinpointhq.com/postings.json';
const ref = { slug: 'workwithus', url: null };

describe('pinpoint', () => {
  const adapter = createPinpointAdapter(
    fakeHttp([{ url: URL, fixture: 'pinpoint-workwithus.json' }]),
  );

  it('maps the fixture to RawJob', async () => {
    const jobs = await adapter.fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      sourceId: '591998',
      title: 'Staff Product Designer',
      locationText: 'Remote; London',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Design',
      employmentType: 'Full Time',
      salaryMin: null,
      applyUrl:
        'https://workwithus.pinpointhq.com/en/postings/fa79e602-e5a1-4ee7-9cee-3bb2a13eb20a',
      // The feed has no posting date.
      postedAt: null,
    });
    // The titled sections follow the description under their own headers.
    expect(jobs[0]?.descriptionHtml).toContain("<h3>What you'll do</h3>");
    expect(jobs[0]?.descriptionHtml).toContain('<h3>What we offer</h3>');
  });

  it('reads compensation when filled and hides it when the company does', async () => {
    // Hand-written minimal body, NOT a captured response: the live feed had every compensation
    // field null, so the value types here (numbers, or numeric strings) are an assumption.
    const posting = {
      id: '1',
      title: 'Engineer',
      url: 'https://x.pinpointhq.com/en/postings/1',
      compensation: '£50,000 - £60,000',
      compensation_minimum: 50000,
      compensation_maximum: '60000',
      compensation_currency: 'GBP',
      compensation_frequency: 'year',
      compensation_visible: true,
    };
    const body = JSON.stringify({
      data: [posting, { ...posting, id: '2', compensation_visible: false }],
    });
    const jobs = await createPinpointAdapter(
      fakeHttp([{ url: 'https://x.pinpointhq.com/postings.json', body }]),
    ).fetch({ slug: 'x', url: null });
    expect(jobs?.[0]).toMatchObject({
      salaryText: '£50,000 - £60,000',
      salaryMin: 50000,
      salaryMax: 60000,
      salaryCurrency: 'GBP',
      salaryPeriod: 'year',
    });
    expect(jobs?.[1]).toMatchObject({ salaryText: null, salaryMin: null, salaryCurrency: null });
  });

  it('returns null for an unknown company', async () => {
    expect(await adapter.fetch({ slug: 'no-such-company', url: null })).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createPinpointAdapter(fakeHttp([{ url: URL, body: '{"postings":[]}' }]));
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });

  it.each([
    ['https://workwithus.pinpointhq.com/en/postings/fa79e602', 'workwithus'],
    ['<a href="https://acme.pinpointhq.com/">Join us</a>', 'acme'],
    ['https://www.pinpointhq.com/about', null],
    ['https://acme.teamtailor.com/jobs', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = adapter.detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: expected, url: null });
  });
});
