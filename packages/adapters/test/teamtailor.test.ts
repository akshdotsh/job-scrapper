// Fixture: real RSS feed of Teamtailor's own career site, trimmed to three items.
import { describe, expect, it } from 'vitest';
import { createTeamtailorAdapter, FeedShapeError } from '../src/index';
import { fakeHttp } from '../src/testing';
import { expectWellFormed } from './helpers';

const URL = 'https://career.teamtailor.com/jobs.rss';
const ref = { slug: 'career', url: null };

describe('teamtailor', () => {
  const adapter = createTeamtailorAdapter(
    fakeHttp([{ url: URL, fixture: 'teamtailor-career.rss' }]),
  );

  it('maps the RSS fixture to RawJob', async () => {
    const jobs = await adapter.fetch(ref);
    if (!jobs) throw new Error('expected jobs');
    expectWellFormed(jobs);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      sourceId: '8796302',
      title: 'Technology Partnerships Manager',
      locationText: 'Stockholm, Sweden',
      remoteHint: false,
      workplaceType: 'hybrid',
      department: 'Integration Operations',
      applyUrl: 'https://career.teamtailor.com/jobs/8796302-technology-partnerships-manager',
      // "Wed, 25 Nov 2026 16:33:05 +0100"
      postedAt: '2026-11-25T15:33:05.000Z',
      countryHint: 'Sweden',
    });
    // The feed escapes its HTML; it comes out as real markup.
    expect(jobs[0]?.descriptionHtml).toMatch(/^<figure>/);
    expect(jobs[0]?.descriptionHtml).not.toContain('&lt;');
    expect(jobs[2]).toMatchObject({ workplaceType: 'onsite' });
  });

  it('returns an empty list for a feed with no items', async () => {
    // Hand-written minimal body: the same channel with its items removed.
    const body =
      '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Acme</title><link>https://acme.teamtailor.com/jobs</link></channel></rss>';
    const empty = createTeamtailorAdapter(
      fakeHttp([{ url: 'https://acme.teamtailor.com/jobs.rss', body }]),
    );
    expect(await empty.fetch({ slug: 'acme', url: null })).toEqual([]);
  });

  it('returns null for an unknown company', async () => {
    expect(await adapter.fetch({ slug: 'no-such-company', url: null })).toBeNull();
  });

  it.each([
    ['<!DOCTYPE html><html><head><title>Teamtailor</title></head><body></body></html>'],
    ['<rss><channel><item><title>No link</title></item></channel></rss>'],
    ['{"data":[]}'],
  ])('throws on a shape it does not recognise: %s', async (body) => {
    const odd = createTeamtailorAdapter(fakeHttp([{ url: URL, body }]));
    await expect(odd.fetch(ref)).rejects.toBeInstanceOf(FeedShapeError);
  });

  it.each([
    ['https://career.teamtailor.com/jobs/8796302-technology-partnerships-manager', 'career'],
    ['<a href="https://acme.teamtailor.com/jobs">Open roles</a>', 'acme'],
    ['https://www.teamtailor.com/en/', null],
    ['https://acme.na.teamtailor.com/jobs', null],
    ['https://acme.pinpointhq.com/', null],
  ])('detect(%s) -> %s', (input, expected) => {
    const hit = adapter.detect?.(input) ?? null;
    expect(hit).toEqual(expected === null ? null : { slug: expected, url: null });
  });
});
