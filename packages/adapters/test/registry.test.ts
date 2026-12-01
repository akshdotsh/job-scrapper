// The Phase 7 sources as the rest of the system sees them: through the registry.
import { describe, expect, it } from 'vitest';
import {
  createRegistry,
  createSecondWaveAdapters,
  DetailCapError,
  IncompleteFeedError,
} from '../src/index';
import { mapDetails, required } from '../src/details';
import { fakeHttp } from '../src/testing';

const FIRST_WAVE = ['workable', 'smartrecruiters', 'personio', 'recruitee'];
const SECOND_WAVE = ['workday', 'bamboohr', 'teamtailor', 'breezy', 'rippling', 'pinpoint'];
const BOARDS: Record<string, string> = {
  remoteok: 'Remote OK',
  jobicy: 'Jobicy',
  arbeitnow: 'Arbeitnow',
  weworkremotely: 'We Work Remotely',
  hackernews: 'Hacker News: Who is hiring',
};

describe('registry with the Phase 7 sources', () => {
  const registry = createRegistry(
    fakeHttp([
      {
        url: 'https://apply.workable.com/api/v1/widget/accounts/huggingface?details=true',
        fixture: 'workable-huggingface.json',
      },
      { url: 'https://remoteok.com/api', fixture: 'remoteok.json' },
    ]),
  );

  it('registers every Phase 7 source, once each, after the core three', () => {
    expect(createSecondWaveAdapters(fakeHttp([])).map((a) => a.provider)).toEqual([
      ...FIRST_WAVE,
      ...SECOND_WAVE,
      ...Object.keys(BOARDS),
    ]);
    expect(registry.all().map((a) => a.provider)).toEqual([
      'greenhouse',
      'lever',
      'ashby',
      ...FIRST_WAVE,
      ...SECOND_WAVE,
      ...Object.keys(BOARDS),
    ]);
  });

  it.each([...FIRST_WAVE, ...SECOND_WAVE])(
    '%s is a company ATS with no attribution',
    (provider) => {
      const adapter = registry.get(provider);
      expect(adapter).toMatchObject({ provider, kind: 'ats', attribution: null });
      expect(adapter?.detect).toBeTypeOf('function');
    },
  );

  it.each(Object.entries(BOARDS))('%s is a board credited as "%s"', (provider, attribution) => {
    const adapter = registry.get(provider);
    expect(adapter).toMatchObject({ provider, kind: 'board', attribution });
    expect(adapter?.detect).toBeUndefined();
  });

  it('still has no adapter for sites that are off limits', () => {
    for (const banned of ['linkedin', 'indeed', 'glassdoor', 'naukri', 'remotive', 'himalayas']) {
      expect(registry.get(banned)).toBeUndefined();
    }
  });

  it('fetches a wrapped first-wave ATS by slug and a board with no slug at all', async () => {
    const workable = await registry.get('workable')?.fetch({ slug: 'huggingface', url: null });
    expect(workable).toHaveLength(4);
    await expect(registry.get('workable')?.fetch({ slug: null, url: null })).rejects.toThrow(
      /no slug/,
    );
    const board = await registry.get('remoteok')?.fetch({ slug: null, url: null });
    expect(board?.every((j) => j.company?.name)).toBe(true);
  });

  it.each([
    [
      'workable',
      '<a class="btn" href="https://apply.workable.com/acme/">See open roles</a>',
      { slug: 'acme', url: null },
    ],
    [
      'smartrecruiters',
      '<a href="https://careers.smartrecruiters.com/AcmeGroup">Careers</a>',
      { slug: 'AcmeGroup', url: null },
    ],
    [
      'personio',
      '<iframe src="https://acme.jobs.personio.de/?language=en"></iframe>',
      { slug: 'acme', url: null },
    ],
    [
      'recruitee',
      '<script src="https://acme.recruitee.com/embed.js"></script>',
      { slug: 'acme', url: null },
    ],
    [
      'workday',
      '<a href="https://acme.wd5.myworkdayjobs.com/en-US/External">Join us</a>',
      { slug: null, url: 'https://acme.wd5.myworkdayjobs.com/en-US/External' },
    ],
    [
      'bamboohr',
      '<a href="https://acme.bamboohr.com/careers">We are hiring</a>',
      { slug: 'acme', url: null },
    ],
    [
      'teamtailor',
      '<a href="https://acme.teamtailor.com/jobs">Open positions</a>',
      { slug: 'acme', url: null },
    ],
    ['breezy', '<a href="https://acme.breezy.hr/">Jobs</a>', { slug: 'acme', url: null }],
    [
      'rippling',
      '<a href="https://ats.rippling.com/acme/jobs">Careers</a>',
      { slug: 'acme', url: null },
    ],
    [
      'pinpoint',
      '<a href="https://acme.pinpointhq.com/">Work with us</a>',
      { slug: 'acme', url: null },
    ],
  ])('detects %s behind a careers page', (provider, html, ref) => {
    const page = `<!doctype html><html><body><nav><a href="/">Home</a></nav>${html}</body></html>`;
    expect(registry.detect(page)).toEqual({ provider, ...ref });
  });

  it.each([
    ['https://remoteok.com/remote-jobs/remote-engineer-acme-1138343'],
    ['https://jobicy.com/jobs/165021-head-of-demand-generation'],
    ['https://www.arbeitnow.com/jobs/companies/acme/engineer-berlin-1'],
    ['https://weworkremotely.com/remote-jobs/acme-engineer'],
    ['<a href="https://www.linkedin.com/company/acme/jobs">LinkedIn</a>'],
  ])('never detects a board or an off-limits site: %s', (input) => {
    expect(registry.detect(input)).toBeNull();
  });
});

describe('detail fetching', () => {
  it('runs one request at a time, in order', async () => {
    const log: string[] = [];
    const out = await mapDetails('x', [1, 2, 3], {}, 0, async (n) => {
      log.push(`start ${n}`);
      await Promise.resolve();
      log.push(`end ${n}`);
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6]);
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
  });

  it('pauses between requests, not before the first', async () => {
    const started = Date.now();
    await mapDetails('x', [1, 2, 3], { detailDelayMs: 30 }, 0, async (n) => n);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(55);
    expect(elapsed).toBeLessThan(500);
  });

  it('refuses a list over the cap without calling anything', async () => {
    let calls = 0;
    const run = mapDetails('x', [1, 2, 3], { maxDetails: 2 }, 0, async () => {
      calls += 1;
    });
    await expect(run).rejects.toBeInstanceOf(DetailCapError);
    await expect(run).rejects.toThrow(/lists 3 postings, over the cap of 2/);
    expect(calls).toBe(0);
  });

  it('rejects as a whole when one item fails', async () => {
    const run = mapDetails('x', [1, 2, 3], {}, 0, async (n) =>
      required('x', `https://example.com/${n}`, n === 2 ? null : n),
    );
    await expect(run).rejects.toBeInstanceOf(IncompleteFeedError);
  });
});
