// Fixture: real response, trimmed to the legal notice plus four jobs (two with a salary).
import { describe, expect, it } from 'vitest';
import { createRemoteOkAdapter, FeedShapeError, HttpError } from '../src/index';
import { repairMojibake } from '../src/remoteok';
import { fakeHttp, readFixture } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const URL = 'https://remoteok.com/api';
const ref = { slug: null, url: null };

describe('remoteok', () => {
  const http = fakeHttp([{ url: URL, fixture: 'remoteok.json' }]);
  const adapter = createRemoteOkAdapter(http);

  it('is a board that credits Remote OK and has no detect()', () => {
    expect(adapter).toMatchObject({
      provider: 'remoteok',
      kind: 'board',
      attribution: 'Remote OK',
    });
    expect(adapter.detect).toBeUndefined();
  });

  it('skips the legal notice and maps the jobs', async () => {
    const jobs = await adapter.fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(urlsOf(http)).toEqual([URL]);
    // Five array elements, four jobs.
    expect(jobs).toHaveLength(4);
    expect(jobs[1]).toMatchObject({
      sourceId: '1138342',
      title: 'Regional Payroll Director, Americas',
      locationText: 'US Only',
      remoteHint: true,
      workplaceType: 'remote',
      salaryMin: 132000,
      salaryMax: 182000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      postedAt: '2026-11-29T03:20:43.000Z',
      company: { name: 'NielsenIQ', website: null },
      tags: ['programming'],
    });
    // salary_min 0 means "not given".
    expect(jobs[0]).toMatchObject({ salaryMin: null, salaryMax: null, salaryCurrency: null });
  });

  it('sends the apply click to the job page on Remote OK, as its terms ask', async () => {
    const jobs = await adapter.fetch(ref);
    for (const job of jobs ?? []) {
      expect(job.applyUrl).toMatch(/^https:\/\/remoteok\.com\/remote-jobs\//i);
      expect(job.company?.name).not.toBe('');
    }
  });

  it('undoes the double encoding the live feed has', async () => {
    const jobs = await adapter.fetch(ref);
    expect(jobs?.[3]?.title).toBe('Senior Account Manager – Environmental Analytical Services');
    // The raw fixture needs repair; what the adapter returns does not.
    const raw = JSON.parse(await readFixture('remoteok.json')) as { description?: string }[];
    expect(raw.some((j) => j.description && repairMojibake(j.description) !== j.description)).toBe(
      true,
    );
    for (const job of jobs ?? []) {
      expect(repairMojibake(job.descriptionHtml)).toBe(job.descriptionHtml);
    }

    // UTF-8 bytes read one character per byte, which is what the feed does.
    const doubleEncoded = (text: string) =>
      Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join('');
    expect(doubleEncoded('é')).toHaveLength(2);
    expect(repairMojibake(doubleEncoded('café – ok 🚀'))).toBe('café – ok 🚀');
    // Real accented text and stray lead bytes are left alone.
    expect(repairMojibake('café Â Ã')).toBe('café Â Ã');
  });

  it('returns null on 404 and throws on 403', async () => {
    expect(await createRemoteOkAdapter(fakeHttp([])).fetch(ref)).toBeNull();
    const blocked = createRemoteOkAdapter(fakeHttp([{ url: URL, status: 403, body: 'no' }]));
    await expect(blocked.fetch(ref)).rejects.toBeInstanceOf(HttpError);
  });

  it.each([
    ['{"jobs":[]}'],
    [
      '[{"legal":"terms"},{"id":"1","title":"renamed field","company":"x","url":"https://remoteok.com/x"}]',
    ],
    ['<html>Just a moment...</html>'],
  ])('throws on a shape it does not recognise: %s', async (body) => {
    const odd = createRemoteOkAdapter(fakeHttp([{ url: URL, body }]));
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });
});
