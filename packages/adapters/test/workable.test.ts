// Fixture: real response for Hugging Face, trimmed to four jobs.
import { describe, expect, it } from 'vitest';
import { createWorkableAdapter, FeedShapeError, HttpError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://apply.workable.com/api/v1/widget/accounts/huggingface?details=true';

describe('workable', () => {
  const adapter = createWorkableAdapter(
    fakeHttp([{ url: URL, fixture: 'workable-huggingface.json' }]),
  );

  it('maps the fixture to RawJob', async () => {
    const jobs = await adapter.fetchJobs('huggingface');
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(4);
    expect(jobs[0]).toMatchObject({
      sourceId: '81B46579FE',
      title: 'Open-Source Machine Learning Engineer - EMEA Remote',
      locationText: 'Paris, Île-de-France, France',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Open Source',
      employmentType: 'Full-time',
      salaryMin: null,
      applyUrl: 'https://apply.workable.com/j/81B46579FE',
      postedAt: '2026-05-29T00:00:00.000Z',
      countryHint: 'FR',
    });
    expect(jobs[0]?.descriptionHtml).toContain('<p>');
  });

  it('returns null for an unknown account', async () => {
    expect(await adapter.fetchJobs('no-such-company')).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createWorkableAdapter(fakeHttp([{ url: URL, body: '{"name":"x","results":[]}' }]));
    await expect(odd.fetchJobs('huggingface')).rejects.toBeInstanceOf(FeedShapeError);
  });

  it('throws on any other status', async () => {
    const blocked = createWorkableAdapter(fakeHttp([{ url: URL, status: 403, body: 'no' }]));
    await expect(blocked.fetchJobs('huggingface')).rejects.toBeInstanceOf(HttpError);
  });

  it.each([
    ['https://apply.workable.com/huggingface/', 'huggingface'],
    ['<a href="https://apply.workable.com/acme-inc/j/81B46579FE/">Apply</a>', 'acme-inc'],
    ['https://acme.workable.com/jobs/123', 'acme'],
    ['https://www.workable.com/api/accounts/acme?details=true', 'acme'],
    ['https://apply.workable.com/j/81B46579FE', null],
    ['https://www.workable.com/pricing', null],
    ['https://jobs.lever.co/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    expect(adapter.detect(input)).toBe(expected);
  });
});
