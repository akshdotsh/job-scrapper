// Fixtures: two real consecutive pages, trimmed to two and three jobs. One job is on both
// pages, as 41 of 300 were in the live responses.
import { describe, expect, it } from 'vitest';
import { createArbeitnowAdapter, FeedShapeError, IncompleteFeedError } from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const URL = 'https://www.arbeitnow.com/api/job-board-api';
const PAGE_2 = `${URL}?page=2`;
const ref = { slug: null, url: null };

const page1: FakeRoute = { url: URL, fixture: 'arbeitnow-page-1.json' };
const page2: FakeRoute = { url: PAGE_2, fixture: 'arbeitnow-page-2.json' };

describe('arbeitnow', () => {
  it('is a board that credits Arbeitnow and has no detect()', () => {
    const adapter = createArbeitnowAdapter(fakeHttp([]));
    expect(adapter).toMatchObject({
      provider: 'arbeitnow',
      kind: 'board',
      attribution: 'Arbeitnow',
    });
    expect(adapter.detect).toBeUndefined();
  });

  it('maps the fixture to RawJob', async () => {
    const jobs = await createArbeitnowAdapter(fakeHttp([page1]), { maxPages: 1 }).fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      sourceId: 'senior-google-ads-managerin-account-strategin-100-remote-berlin-439316',
      title: 'Senior Google Ads Manager:in / Account Strateg:in (m/w/d), 100% Remote',
      locationText: 'Berlin',
      remoteHint: true,
      workplaceType: 'remote',
      employmentType: 'Unbefristeter arbeitsvertrag, berufserfahren',
      // created_at is epoch seconds.
      postedAt: '2026-11-30T17:31:01.000Z',
      company: { name: 'Beilmann Marketing GmbH', website: null },
      tags: ['Remote', 'Marketing and Communication'],
    });
    expect(jobs[0]?.applyUrl).toMatch(/^https:\/\/www\.arbeitnow\.com\/jobs\/companies\//);
    expect(jobs[1]).toMatchObject({ remoteHint: false, workplaceType: null });
  });

  it('follows ?page=N, drops the jobs a later page repeats, and stops at maxPages', async () => {
    const http = fakeHttp([page1, page2]);
    const jobs = await createArbeitnowAdapter(http, { maxPages: 2 }).fetch(ref);
    expect(urlsOf(http)).toEqual([URL, PAGE_2]);
    // Two plus three, one of them on both pages.
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs?.map((j) => j.sourceId)).size).toBe(4);
  });

  it('stops when there is no next link', async () => {
    // Hand-written minimal last page: the real envelope with links.next set to null.
    const last: FakeRoute = { url: PAGE_2, body: '{"data":[],"links":{"next":null},"meta":{}}' };
    const http = fakeHttp([page1, last]);
    expect(await createArbeitnowAdapter(http).fetch(ref)).toHaveLength(2);
    expect(urlsOf(http)).toEqual([URL, PAGE_2]);
  });

  it('fails the whole fetch when a later page is missing', async () => {
    await expect(createArbeitnowAdapter(fakeHttp([page1])).fetch(ref)).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('returns null on 404', async () => {
    expect(await createArbeitnowAdapter(fakeHttp([])).fetch(ref)).toBeNull();
  });

  it('throws on a shape it does not recognise', async () => {
    const odd = createArbeitnowAdapter(fakeHttp([{ url: URL, body: '{"jobs":[]}' }]));
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });
});
