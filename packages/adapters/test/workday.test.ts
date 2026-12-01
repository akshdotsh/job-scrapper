// Fixtures: real responses from Etsy's board (63 postings at capture time, so four pages of
// 20; each page trimmed to one or two postings, with the five matching details whole) and one
// multi-location posting from Pluralsight (its videoInfo block, which held signed media URLs,
// was removed).
import { describe, expect, it } from 'vitest';
import {
  createWorkdayAdapter,
  DetailCapError,
  FeedShapeError,
  IncompleteFeedError,
  parseWorkdayUrl,
} from '../src/index';
import { expectWellFormed, scriptedHttp, type Reply } from './helpers';

const BOARD = 'https://etsy.wd5.myworkdayjobs.com/en-US/Etsy_Careers';
const API = 'https://etsy.wd5.myworkdayjobs.com/wday/cxs/etsy/Etsy_Careers';
const fast = { detailDelayMs: 0 };

const offsetOf = (body: string | undefined) =>
  (JSON.parse(body ?? '{}') as { offset: number }).offset;

/** Serves the list by the offset in the POST body and details by the last path segment. */
function etsy(overrides: (url: string, method: string) => Reply | undefined | null = () => null) {
  return scriptedHttp((url, req) => {
    const method = req.method ?? 'GET';
    const override = overrides(url, method);
    if (override !== null) return override;
    if (method === 'POST' && url === `${API}/jobs`) {
      return { fixture: `workday-etsy-jobs-${offsetOf(req.body)}.json` };
    }
    if (method === 'GET' && url.startsWith(`${API}/job/`)) {
      return { fixture: `workday-etsy-job-${url.split('/').pop()}.json` };
    }
    return undefined;
  });
}

describe('workday', () => {
  it('pages through the POST list 20 at a time, then fetches each posting', async () => {
    const http = etsy();
    const jobs = await createWorkdayAdapter(http, fast).fetch({ slug: null, url: BOARD });
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(5);

    const posts = http.calls.filter((c) => c.req.method === 'POST');
    expect(posts.map((c) => c.url)).toEqual(Array(4).fill(`${API}/jobs`));
    // `total` is 63 on the first page and 0 on the others; paging still reaches offset 60.
    expect(posts.map((c) => offsetOf(c.req.body))).toEqual([0, 20, 40, 60]);
    expect(JSON.parse(posts[0]?.req.body ?? '')).toEqual({
      appliedFacets: {},
      limit: 20,
      offset: 0,
      searchText: '',
    });
    expect(posts[0]?.req.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(http.calls.slice(4).map((c) => c.url)).toEqual([
      `${API}/job/Remote-NY/Staff-Quantitative-Researcher_JR6160-1`,
      `${API}/job/Brooklyn-New-York/Senior-Product-Designer--Core-Seller_JR5762-1`,
      `${API}/job/Brooklyn-New-York/Director-of-Engineering--Machine-Learning-Recommendations_JR5885-1`,
      `${API}/job/Brooklyn-New-York/Manager--Seller-Retention---Engagement-Marketing_JR6107`,
      `${API}/job/Brooklyn-New-York/Senior-Director--Total-Rewards_JR5829-1`,
    ]);

    expect(jobs[0]).toMatchObject({
      sourceId: 'f111607ed514100105331aff10b00000',
      title: 'Staff Quantitative Researcher',
      locationText: 'Remote, NY',
      remoteHint: true,
      workplaceType: 'remote',
      employmentType: 'Full time',
      applyUrl:
        'https://etsy.wd5.myworkdayjobs.com/Etsy_Careers/job/Remote-NY/Staff-Quantitative-Researcher_JR6160-1',
      postedAt: '2026-11-30T00:00:00.000Z',
      countryHint: 'US',
    });
    // "Partially Remote" at Etsy.
    expect(jobs[2]).toMatchObject({ workplaceType: 'hybrid', remoteHint: false });
  });

  it('joins additional locations (Pluralsight fixture, single page)', async () => {
    const api = 'https://pluralsight.wd1.myworkdayjobs.com/wday/cxs/pluralsight/Careers';
    const http = scriptedHttp((url, req) => {
      if (req.method === 'POST' && url === `${api}/jobs`)
        return { fixture: 'workday-pluralsight-jobs-0.json' };
      if (url === `${api}/job/Hybrid---Texas-Westlake/Compensation-Partner_R0014470-1`) {
        return { fixture: 'workday-pluralsight-job-Compensation-Partner_R0014470-1.json' };
      }
      return undefined;
    });
    const jobs = await createWorkdayAdapter(http, fast).fetch({
      slug: null,
      url: 'https://pluralsight.wd1.myworkdayjobs.com/Careers',
    });
    expect(http.calls).toHaveLength(2);
    expect(jobs?.[0]).toMatchObject({
      title: 'Compensation Partner',
      locationText: 'Hybrid - Texas (Westlake); Remote - USA',
      remoteHint: true,
      postedAt: '2026-11-10T00:00:00.000Z',
    });
  });

  it('returns null when the site does not exist (404 on the first page)', async () => {
    const http = scriptedHttp(() => undefined);
    expect(await createWorkdayAdapter(http, fast).fetch({ slug: null, url: BOARD })).toBeNull();
  });

  it('fails the whole fetch when a later page or a detail is missing', async () => {
    // The second POST (offset 20) answers 404.
    const noPage = etsy((_url, method) =>
      method === 'POST' && noPage.calls.length > 1 ? undefined : null,
    );
    await expect(
      createWorkdayAdapter(noPage, fast).fetch({ slug: null, url: BOARD }),
    ).rejects.toBeInstanceOf(IncompleteFeedError);

    const noDetail = etsy((url) => (url.endsWith('_JR6107') ? undefined : null));
    await expect(
      createWorkdayAdapter(noDetail, fast).fetch({ slug: null, url: BOARD }),
    ).rejects.toBeInstanceOf(IncompleteFeedError);
  });

  it('refuses a board over the detail cap after one request', async () => {
    const http = etsy();
    const adapter = createWorkdayAdapter(http, { ...fast, maxDetails: 60 });
    await expect(adapter.fetch({ slug: null, url: BOARD })).rejects.toBeInstanceOf(DetailCapError);
    expect(http.calls).toHaveLength(1);
  });

  it('throws on a shape it does not recognise', async () => {
    const http = scriptedHttp(() => ({ body: '{"errorCode":"HTTP_400","httpStatus":400}' }));
    await expect(
      createWorkdayAdapter(http, fast).fetch({ slug: null, url: BOARD }),
    ).rejects.toBeInstanceOf(FeedShapeError);
  });

  it('needs the full board URL, not a slug', async () => {
    const adapter = createWorkdayAdapter(etsy(), fast);
    await expect(adapter.fetch({ slug: 'etsy', url: null })).rejects.toThrow(/full board URL/);
    await expect(adapter.fetch({ slug: null, url: 'https://etsy.com/careers' })).rejects.toThrow(
      /full board URL/,
    );
  });

  it.each([
    [BOARD, { origin: 'https://etsy.wd5.myworkdayjobs.com', tenant: 'etsy', site: 'Etsy_Careers' }],
    [
      'https://acme.wd103.myworkdayjobs.com/External/job/Berlin/Engineer_R1',
      { origin: 'https://acme.wd103.myworkdayjobs.com', tenant: 'acme', site: 'External' },
    ],
    [
      `${API}/jobs`,
      { origin: 'https://etsy.wd5.myworkdayjobs.com', tenant: 'etsy', site: 'Etsy_Careers' },
    ],
    ['https://etsy.wd5.myworkdayjobs.com/', null],
    ['https://example.com/en-US/External', null],
    ['not a url', null],
  ])('parseWorkdayUrl(%s)', (input, expected) => {
    expect(parseWorkdayUrl(input)).toEqual(expected);
  });

  it.each([
    [
      '<a href="https://acme.wd5.myworkdayjobs.com/en-US/External">Careers</a>',
      'https://acme.wd5.myworkdayjobs.com/en-US/External',
    ],
    [
      'https://acme.wd1.myworkdayjobs.com/External/job/Berlin/Engineer_R1?source=x',
      'https://acme.wd1.myworkdayjobs.com/External',
    ],
    [
      'fetch("https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/External/jobs")',
      'https://acme.wd3.myworkdayjobs.com/External',
    ],
    ['https://www.workday.com/en-us/company/careers.html', null],
    ['https://acme.wd5.myworkdayjobs.com/', null],
    ['https://jobs.lever.co/acme', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = createWorkdayAdapter(etsy(), fast).detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: null, url: expected });
  });
});
