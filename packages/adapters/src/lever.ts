// Lever public postings API. EU accounts answer on api.eu.lever.co, so a 404 on the global
// host is retried there. Slugs are case-sensitive.
// https://github.com/lever/postings-api
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient } from './http';
import type { AtsAdapter, RawJob, SalaryPeriod, WorkplaceType } from './types';
import { clean, firstMatch, joinLocations, remoteHintFrom, toIso } from './util';

const posting = z.object({
  id: z.string(),
  text: z.string(),
  hostedUrl: z.string(),
  applyUrl: z.string().nullable().optional(),
  createdAt: z.number().nullable().optional(),
  categories: z
    .object({
      commitment: z.string().nullable().optional(),
      department: z.string().nullable().optional(),
      location: z.string().nullable().optional(),
      team: z.string().nullable().optional(),
      allLocations: z.array(z.string()).nullable().optional(),
    })
    .nullable()
    .optional(),
  description: z.string().nullable().optional(),
  lists: z
    .array(
      z.object({
        text: z.string().nullable().optional(),
        content: z.string().nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
  additional: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  workplaceType: z.string().nullable().optional(),
  salaryDescription: z.string().nullable().optional(),
  salaryRange: z
    .object({
      min: z.number().nullable().optional(),
      max: z.number().nullable().optional(),
      currency: z.string().nullable().optional(),
      interval: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const feed = z.array(posting);

const HOSTS = ['https://api.lever.co', 'https://api.eu.lever.co'];
const DETECT = [
  /jobs\.(?:eu\.)?lever\.co\/([A-Za-z0-9._-]+)/i,
  /api\.(?:eu\.)?lever\.co\/v0\/postings\/([A-Za-z0-9._-]+)/i,
];

function workplace(value: string | null | undefined): WorkplaceType | null {
  const v = value?.toLowerCase();
  if (v === 'remote') return 'remote';
  if (v === 'hybrid') return 'hybrid';
  if (v === 'onsite' || v === 'on-site') return 'onsite';
  return null;
}

function period(interval: string | null | undefined): SalaryPeriod | null {
  const v = interval?.toLowerCase() ?? '';
  if (v.includes('year')) return 'year';
  if (v.includes('month')) return 'month';
  if (v.includes('week')) return 'week';
  if (v.includes('day')) return 'day';
  if (v.includes('hour')) return 'hour';
  return null;
}

function buildDescription(p: z.infer<typeof posting>): string {
  const parts = [p.description ?? ''];
  for (const list of p.lists ?? []) {
    if (list.text) parts.push(`<h3>${list.text}</h3>`);
    if (list.content) parts.push(`<ul>${list.content}</ul>`);
  }
  if (p.additional) parts.push(p.additional);
  return parts.filter(Boolean).join('\n');
}

export function createLeverAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'lever',

    async fetchJobs(slug) {
      let data: unknown | null = null;
      for (const host of HOSTS) {
        data = await getJson(http, `${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`);
        if (data !== null) break;
      }
      if (data === null) return null;

      return parseFeed('lever', feed, data).map((p): RawJob => {
        const cat = p.categories ?? {};
        const location = joinLocations([cat.location, ...(cat.allLocations ?? [])]);
        const type = workplace(p.workplaceType);
        return {
          sourceId: p.id,
          title: p.text.trim(),
          descriptionHtml: buildDescription(p),
          locationText: location,
          remoteHint: type === 'remote' ? true : type ? false : remoteHintFrom(location),
          department: clean(cat.department) ?? clean(cat.team),
          employmentType: clean(cat.commitment),
          salaryText: clean(p.salaryDescription),
          salaryMin: p.salaryRange?.min ?? null,
          salaryMax: p.salaryRange?.max ?? null,
          salaryCurrency: clean(p.salaryRange?.currency),
          salaryPeriod: period(p.salaryRange?.interval),
          applyUrl: p.hostedUrl,
          postedAt: toIso(p.createdAt),
          workplaceType: type,
          countryHint: clean(p.country),
        };
      });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT);
    },
  };
}
