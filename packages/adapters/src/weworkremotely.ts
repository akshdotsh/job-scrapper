// We Work Remotely public RSS feed: the latest 100 or so jobs, descriptions included.
// Terms (https://weworkremotely.com/remote-job-rss-feed): "Anyone can use the feed, all we ask
// is that you attribute the links back to We Work Remotely." So applyUrl is the job's page on
// We Work Remotely and attribution is 'We Work Remotely'.
// Titles are "Company: Job title". A few descriptions open with the company's own URL.
import { z } from 'zod';
import { getText, parseFeed, type HttpClient } from './http';
import type { RawJob, SourceAdapter } from './types';
import { clean, toIso } from './util';
import { oneOrMany, parseXml, xmlText } from './xml';

const text = xmlText.nullable().optional();

const item = z.object({
  title: xmlText,
  link: xmlText,
  guid: text,
  description: text,
  pubDate: text,
  region: text,
  category: text,
  type: text,
  skills: text,
  'media:content': z.object({ '@_url': z.string().nullable().optional() }).nullable().optional(),
});

const feed = z.object({
  rss: z.object({ channel: z.object({ item: oneOrMany(item).optional() }) }),
});

export const WEWORKREMOTELY_URL = 'https://weworkremotely.com/remote-jobs.rss';

const COMPANY_URL = /<strong>URL:<\/strong>\s*<a[^>]*href="(https?:\/\/[^"]+)"/i;

export function createWeWorkRemotelyAdapter(http: HttpClient): SourceAdapter {
  return {
    provider: 'weworkremotely',
    kind: 'board',
    attribution: 'We Work Remotely',

    async fetch() {
      const body = await getText(http, WEWORKREMOTELY_URL);
      if (body === null) return null;
      const items = parseFeed('weworkremotely', feed, parseXml('weworkremotely', body)).rss.channel
        .item;

      return (items ?? []).map((i): RawJob => {
        const split = i.title.indexOf(': ');
        const company = split > 0 ? i.title.slice(0, split).trim() : null;
        const title = split > 0 ? i.title.slice(split + 2).trim() : i.title.trim();
        const description = i.description ?? '';
        const slug = (clean(i.guid) ?? i.link).replace(/\/+$/, '').split('/').pop();
        return {
          sourceId: slug || i.link,
          title,
          descriptionHtml: description,
          // Where applicants may live: "USA Only", "Anywhere in the World".
          locationText: clean(i.region) ?? '',
          remoteHint: true,
          department: clean(i.category),
          employmentType: clean(i.type),
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          applyUrl: i.link,
          postedAt: toIso(i.pubDate),
          workplaceType: 'remote',
          company: company
            ? {
                name: company,
                website: COMPANY_URL.exec(description)?.[1] ?? null,
                logoUrl: clean(i['media:content']?.['@_url']),
              }
            : null,
          tags: (i.skills ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        };
      });
    },
  };
}
