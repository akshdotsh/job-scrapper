// Fixture: real RSS feed, trimmed to four items (the first three and the last).
import { describe, expect, it } from 'vitest';
import { createWeWorkRemotelyAdapter, FeedShapeError, HttpError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://weworkremotely.com/remote-jobs.rss';
const ref = { slug: null, url: null };

describe('weworkremotely', () => {
  const adapter = createWeWorkRemotelyAdapter(
    fakeHttp([{ url: URL, fixture: 'weworkremotely.rss' }]),
  );

  it('is a board that credits We Work Remotely and has no detect()', () => {
    expect(adapter).toMatchObject({
      provider: 'weworkremotely',
      kind: 'board',
      attribution: 'We Work Remotely',
    });
    expect(adapter.detect).toBeUndefined();
  });

  it('maps the RSS fixture, splitting "Company: Title"', async () => {
    const jobs = await adapter.fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(4);
    expect(jobs[0]).toMatchObject({
      sourceId: 'matillion-director-partner-marketing-programs',
      title: 'Director, Partner Marketing Programs',
      locationText: 'USA Only',
      remoteHint: true,
      workplaceType: 'remote',
      department: 'Sales and Marketing',
      employmentType: 'Full-Time',
      // The job's page on We Work Remotely: the feed's terms ask for the link back.
      applyUrl:
        'https://weworkremotely.com/remote-jobs/matillion-director-partner-marketing-programs',
      // "Mon, 30 Nov 2026 19:00:34 +0000"
      postedAt: '2026-11-30T19:00:34.000Z',
      company: {
        name: 'Matillion',
        website: null,
        logoUrl: 'https://wwr-pro.s3.amazonaws.com/logos/0171/7239/logo.gif',
      },
    });
    expect(jobs[0]?.descriptionHtml).not.toContain('&lt;');
  });

  it("reads the company's own URL and the skills when the item has them", async () => {
    const jobs = await adapter.fetch(ref);
    expect(jobs?.[3]).toMatchObject({
      title: 'Senior UX Designer',
      locationText: 'Anywhere in the World',
      company: { name: 'Seat Geek', website: 'https://seatgeek.com/', logoUrl: null },
      tags: ['UI/UX Design'],
    });
  });

  it('returns null on 404 and throws on 403', async () => {
    expect(await createWeWorkRemotelyAdapter(fakeHttp([])).fetch(ref)).toBeNull();
    const blocked = createWeWorkRemotelyAdapter(fakeHttp([{ url: URL, status: 403, body: 'no' }]));
    await expect(blocked.fetch(ref)).rejects.toBeInstanceOf(HttpError);
  });

  it.each([
    ['<html><head><title>Just a moment...</title></head><body></body></html>'],
    ['<rss><channel><item><description>no title or link</description></item></channel></rss>'],
    ['[]'],
  ])('throws on a shape it does not recognise: %s', async (body) => {
    const odd = createWeWorkRemotelyAdapter(fakeHttp([{ url: URL, body }]));
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });
});
