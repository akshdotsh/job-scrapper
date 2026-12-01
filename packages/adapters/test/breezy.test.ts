// Fixtures: real responses for Blenderbox. The list is trimmed to three postings; the three
// posting pages are whole HTML.
import { describe, expect, it } from 'vitest';
import {
  createBreezyAdapter,
  DetailCapError,
  FeedShapeError,
  IncompleteFeedError,
} from '../src/index';
import { fakeHttp, type FakeRoute } from '../src/testing';
import { expectWellFormed, urlsOf } from './helpers';

const HOST = 'https://blenderbox.breezy.hr';
const fast = { detailDelayMs: 0 };
const ref = { slug: 'blenderbox', url: null };
const IDS = [
  '11b55c4e2019-python-technical-architect',
  '11fce19020eb-senior-net-software-engineer-contract-remote',
  '0cc5617a068d-senior-digital-project-manager',
];

const list: FakeRoute = { url: `${HOST}/json`, fixture: 'breezy-blenderbox.json' };
const pages = (ids: string[]): FakeRoute[] =>
  ids.map((id) => ({ url: `${HOST}/p/${id}`, fixture: `breezy-blenderbox-${id}.html` }));

describe('breezy', () => {
  it('reads the list, then the JobPosting block of each posting page', async () => {
    const http = fakeHttp([list, ...pages(IDS)]);
    const jobs = await createBreezyAdapter(http, fast).fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(urlsOf(http)).toEqual([`${HOST}/json`, ...IDS.map((id) => `${HOST}/p/${id}`)]);
    expect(jobs[0]).toMatchObject({
      sourceId: '11b55c4e2019',
      title: 'Python Technical Architect',
      locationText: 'United States',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Engineering',
      employmentType: 'Full-Time',
      salaryText: '$125,000 – $170,000 / year',
      salaryMin: null,
      applyUrl: 'https://blenderbox.breezy.hr/p/11b55c4e2019-python-technical-architect',
      postedAt: '2024-06-24T20:34:40.494Z',
      countryHint: 'US',
    });
    expect(jobs[0]?.descriptionHtml).toMatch(/^<p>Blenderbox is actively seeking/);
    // An empty salary string in the feed is "not given".
    expect(jobs[1]?.salaryText).toBeNull();
  });

  it('fails the whole fetch when a posting page is missing', async () => {
    const http = fakeHttp([list, ...pages(IDS.slice(0, 2))]);
    await expect(createBreezyAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(
      IncompleteFeedError,
    );
  });

  it('fails the whole fetch when a posting page has no JobPosting block', async () => {
    // Live behaviour for a posting that has gone: a redirect to the board home.
    const home: FakeRoute = {
      url: `${HOST}/p/${IDS[2]}`,
      body: '<html><body>Open roles</body></html>',
    };
    const http = fakeHttp([list, ...pages(IDS.slice(0, 2)), home]);
    await expect(createBreezyAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });

  it('refuses a list over the detail cap', async () => {
    const http = fakeHttp([list, ...pages(IDS)]);
    const adapter = createBreezyAdapter(http, { ...fast, maxDetails: 2 });
    await expect(adapter.fetch(ref)).rejects.toBeInstanceOf(DetailCapError);
    expect(urlsOf(http)).toEqual([`${HOST}/json`]);
  });

  it('returns null for an unknown company and [] for an empty board', async () => {
    expect(await createBreezyAdapter(fakeHttp([]), fast).fetch(ref)).toBeNull();
    // "[]" is the live answer of a board with nothing published.
    const empty = fakeHttp([{ url: 'https://breezy-hr.breezy.hr/json', body: '[]' }]);
    expect(await createBreezyAdapter(empty, fast).fetch({ slug: 'breezy-hr', url: null })).toEqual(
      [],
    );
  });

  it('throws on a shape it does not recognise', async () => {
    const http = fakeHttp([{ url: `${HOST}/json`, body: '{"positions":[]}' }]);
    await expect(createBreezyAdapter(http, fast).fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });

  it.each([
    ['https://blenderbox.breezy.hr/p/11b55c4e2019-python-technical-architect', 'blenderbox'],
    ['<a href="//acme-co.breezy.hr">Jobs</a>', 'acme-co'],
    ['https://breezy.hr/resources/job-descriptions/software-engineer', null],
    ['https://app.breezy.hr/signin', null],
    ['https://acme.bamboohr.com/careers', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = createBreezyAdapter(fakeHttp([]), fast).detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: expected, url: null });
  });
});
