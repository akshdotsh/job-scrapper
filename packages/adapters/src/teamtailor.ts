// Teamtailor career-site RSS feed at {company}.teamtailor.com/jobs.rss (shape taken from a
// live response). One call, descriptions included. No salary or employment-type field.
// The feed is reported capped at 100 jobs; that was not checked (the captured site had 16).
// Sites on a custom domain or on the {company}.na.teamtailor.com region are not covered.
import { z } from 'zod';
import { getText, parseFeed, type HttpClient } from './http';
import { isHostLabel, joinPlace } from './mapping';
import type { RawJob, SourceAdapter, WorkplaceType } from './types';
import { clean, firstMatch, joinLocations, toIso } from './util';
import { oneOrMany, parseXml, xmlText } from './xml';

const text = xmlText.nullable().optional();

const place = z.object({ 'tt:name': text, 'tt:city': text, 'tt:country': text });

const item = z.object({
  title: xmlText,
  description: text,
  pubDate: text,
  link: xmlText,
  remoteStatus: text,
  guid: text,
  'tt:locations': z
    .union([z.literal(''), z.object({ 'tt:location': oneOrMany(place).optional() })])
    .nullable()
    .optional(),
  'tt:department': text,
});

const feed = z.object({
  rss: z.object({ channel: z.object({ item: oneOrMany(item).optional() }) }),
});

const DETECT = [/\/\/([A-Za-z0-9-]+)\.teamtailor\.com/i];
// 'na' is the North America region label in {company}.na.teamtailor.com, not a company.
const RESERVED = ['www', 'na', 'app', 'api', 'docs', 'support', 'partner', 'status', 'cdn'];

// Live feeds showed "hybrid" and "none"; "fully" is the third value Teamtailor's API documents.
function workplace(status: string | null | undefined): WorkplaceType | null {
  if (status === 'fully') return 'remote';
  if (status === 'hybrid') return 'hybrid';
  if (status === 'none') return 'onsite';
  return null;
}

export function createTeamtailorAdapter(http: HttpClient): SourceAdapter {
  return {
    provider: 'teamtailor',
    kind: 'ats',
    attribution: null,

    async fetch(ref) {
      const slug = ref.slug;
      if (!slug) throw new Error('teamtailor source has no slug');
      if (!isHostLabel(slug)) return null;
      const body = await getText(http, `https://${slug}.teamtailor.com/jobs.rss`);
      if (body === null) return null;
      const items = parseFeed('teamtailor', feed, parseXml('teamtailor', body)).rss.channel.item;

      return (items ?? []).map((i): RawJob => {
        const locations = typeof i['tt:locations'] === 'object' ? i['tt:locations'] : null;
        const places = locations?.['tt:location'] ?? [];
        const type = workplace(i.remoteStatus);
        return {
          // The number in /jobs/8796302-title is the id people see; the guid is the fallback.
          sourceId: /\/jobs\/(\d+)/.exec(i.link)?.[1] ?? clean(i.guid) ?? i.link,
          title: i.title.trim(),
          descriptionHtml: i.description ?? '',
          locationText: joinLocations(
            places.map((p) => joinPlace([p['tt:city'], p['tt:country']]) || p['tt:name']),
          ),
          remoteHint: type === 'remote' ? true : type ? false : null,
          department: clean(i['tt:department']),
          employmentType: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          applyUrl: i.link,
          postedAt: toIso(i.pubDate),
          workplaceType: type,
          countryHint: clean(places[0]?.['tt:country']),
        };
      });
    },

    detect(urlOrHtml) {
      const slug = firstMatch(urlOrHtml, DETECT, RESERVED);
      return slug ? { slug, url: null } : null;
    },
  };
}
