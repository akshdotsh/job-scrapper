import { describe, expect, it } from 'vitest';
import {
  createHackerNewsAdapter,
  FeedShapeError,
  HACKERNEWS_SEARCH_URL,
  hackerNewsItemUrl,
  parseHiringComment,
} from '../src/index';
import { fakeHttp } from '../src/testing';

// Both fixtures are real responses from hn.algolia.com (2 Dec 2026 thread list, November 2026
// thread), trimmed to a few comments; the email addresses in them were replaced.
const NOVEMBER = 50338728;
const OCTOBER = 49922569;
// Hand-written: the October thread is only needed as a second, empty thread.
const EMPTY_THREAD = JSON.stringify({ id: OCTOBER, children: [] });

function adapterWith(extra: Parameters<typeof fakeHttp>[0] = []) {
  const http = fakeHttp([
    { url: HACKERNEWS_SEARCH_URL, fixture: 'hackernews-search.json' },
    { url: hackerNewsItemUrl(NOVEMBER), fixture: `hackernews-item-${NOVEMBER}.json` },
    ...extra,
  ]);
  return { http, adapter: createHackerNewsAdapter(http) };
}

describe('hackernews', () => {
  it('reads the two newest "Who is hiring?" threads and skips "Who wants to be hired?"', async () => {
    const { http, adapter } = adapterWith([
      { url: hackerNewsItemUrl(OCTOBER), body: EMPTY_THREAD },
    ]);
    const jobs = await adapter.fetch({ slug: null, url: HACKERNEWS_SEARCH_URL });
    if (!jobs) throw new Error('expected jobs');
    expect(http.calls.map((c) => c.url)).toEqual([
      HACKERNEWS_SEARCH_URL,
      hackerNewsItemUrl(NOVEMBER),
      hackerNewsItemUrl(OCTOBER),
    ]);
    // Six comments in the fixture have an "A | B | C" header; free-text and empty ones are skipped.
    expect(jobs).toHaveLength(6);
    for (const job of jobs) {
      expect(job.applyUrl).toBe(`https://news.ycombinator.com/item?id=${job.sourceId}`);
      expect(job.company?.name).toBeTruthy();
      expect(job.descriptionHtml.length).toBeGreaterThan(40);
      expect(job.postedAt).toMatch(/^2026-11-/);
    }
    expect(new Set(jobs.map((j) => j.sourceId)).size).toBe(jobs.length);
  });

  it('maps the header line of a real posting', async () => {
    const { adapter } = adapterWith([{ url: hackerNewsItemUrl(OCTOBER), body: EMPTY_THREAD }]);
    const jobs = await adapter.fetch({ slug: null, url: null });
    const first = jobs?.find((j) => j.company?.name === 'Simple Analytics');
    expect(first).toMatchObject({
      sourceId: '50338732',
      title: 'DevOps Engineer',
      remoteHint: true,
      workplaceType: 'remote',
      employmentType: 'Full-time',
      salaryText: '€5,000/month (full-time)',
    });
    expect(first?.locationText).toContain('REMOTE (worldwide, any timezone)');
    expect(first?.company?.website).toMatch(/^https:\/\//);
  });

  it('has no detect(): a board is never found on a careers page', () => {
    expect(createHackerNewsAdapter(fakeHttp([])).detect).toBeUndefined();
    expect(createHackerNewsAdapter(fakeHttp([])).attribution).toBe('Hacker News: Who is hiring');
  });

  it('returns null when the search endpoint is gone', async () => {
    expect(await createHackerNewsAdapter(fakeHttp([])).fetch({ slug: null, url: null })).toBeNull();
  });

  it('fails when a listed thread cannot be read, instead of returning fewer jobs', async () => {
    const { adapter } = adapterWith(); // October thread answers 404
    await expect(adapter.fetch({ slug: null, url: null })).rejects.toThrow(/49922569/);
  });

  it('throws on a shape it does not recognise', async () => {
    const adapter = createHackerNewsAdapter(
      fakeHttp([{ url: HACKERNEWS_SEARCH_URL, body: '{"results":[]}' }]),
    );
    await expect(adapter.fetch({ slug: null, url: null })).rejects.toBeInstanceOf(FeedShapeError);
  });
});

describe('parseHiringComment', () => {
  const at = '2026-11-02T16:05:00.000Z';
  const parse = (text: string) => parseHiringComment({ id: 1, text, created_at: at });

  it.each([
    [
      'Acme (YC W24) | Senior Backend Engineer | Bengaluru, India | ONSITE | ₹40-60 LPA<p>We build things.',
      {
        company: 'Acme',
        title: 'Senior Backend Engineer',
        type: 'onsite',
        location: 'Bengaluru, India; ONSITE',
      },
    ],
    [
      'Kestrel Labs | Founding Engineer | REMOTE (US) or NYC | Full-time | $160k-$200k',
      {
        company: 'Kestrel Labs',
        title: 'Founding Engineer',
        type: 'remote',
        location: 'REMOTE (US) or NYC',
      },
    ],
    [
      'Shepherd (Series B) | ONSITE | San Francisco, CA<p>Hiring across engineering.',
      {
        company: 'Shepherd',
        title: 'Multiple roles',
        type: 'onsite',
        location: 'ONSITE; San Francisco, CA',
      },
    ],
    [
      'Northwind | Product Designer | REMOTE or ONSITE (London) | https://northwind.example/jobs',
      {
        company: 'Northwind',
        title: 'Product Designer',
        type: null,
        location: 'REMOTE or ONSITE (London)',
      },
    ],
  ])('%s', (text, expected) => {
    const job = parse(text);
    expect(job?.company?.name).toBe(expected.company);
    expect(job?.title).toBe(expected.title);
    expect(job?.workplaceType).toBe(expected.type);
    expect(job?.locationText).toBe(expected.location);
  });

  it('skips free text, deleted comments and updates', () => {
    expect(
      parse("UPDATE (Nov 13): We're no longer taking applications for these roles."),
    ).toBeNull();
    expect(parse('We are hiring engineers in Berlin | email us')).toBeNull();
    expect(parseHiringComment({ id: 2, text: null })).toBeNull();
    expect(parse('')).toBeNull();
  });

  it('takes the company link, never a Hacker News one', () => {
    const job = parse(
      'Acme | Engineer | Remote<p>See <a href="https:&#x2F;&#x2F;news.ycombinator.com&#x2F;item?id=1">thread</a> ' +
        'and <a href="https:&#x2F;&#x2F;acme.example&#x2F;careers" rel="nofollow">careers</a>',
    );
    expect(job?.company?.website).toBe('https://acme.example');
  });
});
