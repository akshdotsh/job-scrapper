// Fixtures: real responses for PayByPhone. The list is trimmed to three openings; the three
// detail responses are whole.
import { describe, expect, it } from 'vitest';
import {
  createBambooHrAdapter,
  DetailCapError,
  FeedShapeError,
  IncompleteFeedError,
} from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, scriptedHttp, urlsOf } from './helpers';

const BASE = 'https://paybyphone.bamboohr.com/careers';
const fast = { detailDelayMs: 0 };
const ref = { slug: 'paybyphone', url: null };

const list: FakeRoute = { url: `${BASE}/list`, fixture: 'bamboohr-paybyphone-list.json' };
const details = (ids: string[]): FakeRoute[] =>
  ids.map((id) => ({ url: `${BASE}/${id}/detail`, fixture: `bamboohr-paybyphone-job-${id}.json` }));

describe('bamboohr', () => {
  it('reads the list, then one detail per opening', async () => {
    const http = fakeHttp([list, ...details(['74', '76', '82'])]);
    const jobs = await createBambooHrAdapter(http, fast).fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(urlsOf(http)).toEqual([
      `${BASE}/list`,
      `${BASE}/74/detail`,
      `${BASE}/76/detail`,
      `${BASE}/82/detail`,
    ]);
    expect(jobs[0]).toMatchObject({
      sourceId: '74',
      title: 'Site Reliability Engineer',
      locationText: 'Vancouver, British Columbia, Canada',
      remoteHint: null,
      department: 'Technology',
      salaryText: '$110,000 - $120,000',
      salaryMin: null,
      applyUrl: 'https://paybyphone.bamboohr.com/careers/74',
      postedAt: '2026-08-31T00:00:00.000Z',
      countryHint: 'Canada',
    });
    // locationType "1": no office address, candidate location only.
    expect(jobs[1]).toMatchObject({
      locationText: 'San Francisco, California, United States',
      remoteHint: true,
      workplaceType: 'remote',
    });
  });

  it('fails the whole fetch when one detail is missing', async () => {
    const http = fakeHttp([list, ...details(['74', '76'])]);
    await expect(createBambooHrAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('refuses a list over the detail cap', async () => {
    const http = fakeHttp([list, ...details(['74', '76', '82'])]);
    const adapter = createBambooHrAdapter(http, { ...fast, maxDetails: 2 });
    await expect(adapter.fetch(ref)).rejects.toBeInstanceOf(DetailCapError);
    expect(urlsOf(http)).toEqual([`${BASE}/list`]);
  });

  it('returns null on 404', async () => {
    expect(await createBambooHrAdapter(fakeHttp([]), fast).fetch(ref)).toBeNull();
  });

  it('returns null when an unknown subdomain redirects to the marketing site', async () => {
    // Live behaviour: 302 to https://www.bamboohr.com/, which then answers 200 with HTML.
    const http = scriptedHttp(() => ({
      body: '<!doctype html><html></html>',
      url: 'https://www.bamboohr.com/',
    }));
    expect(await createBambooHrAdapter(http, fast).fetch({ slug: 'nobody', url: null })).toBeNull();
  });

  it('returns an empty list for a company with nothing open', async () => {
    // Body copied from a live account with no openings.
    const http = fakeHttp([
      {
        url: 'https://g2.bamboohr.com/careers/list',
        body: '{"meta":{"totalCount":0},"result":[]}',
      },
    ]);
    expect(await createBambooHrAdapter(http, fast).fetch({ slug: 'g2', url: null })).toEqual([]);
  });

  it.each([['{"meta":{"totalCount":1},"jobs":[]}'], ['<html>Sign in</html>']])(
    'throws on a shape it does not recognise: %s',
    async (body) => {
      const http = fakeHttp([{ url: `${BASE}/list`, body }]);
      await expect(createBambooHrAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(
        FeedShapeError,
      );
    },
  );

  it('needs a slug', async () => {
    await expect(
      createBambooHrAdapter(fakeHttp([]), fast).fetch({ slug: null, url: null }),
    ).rejects.toThrow(/no slug/);
  });

  it.each([
    ['https://paybyphone.bamboohr.com/careers/74', 'paybyphone'],
    ['<iframe src="https://acme.bamboohr.com/jobs/embed2.php"></iframe>', 'acme'],
    ['https://www.bamboohr.com/careers/', null],
    ['https://documentation.bamboohr.com/docs', null],
    ['https://acme.breezy.hr/', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = createBambooHrAdapter(fakeHttp([]), fast).detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: expected, url: null });
  });
});
