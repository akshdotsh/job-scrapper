// Personio XML feed of open positions. German without the language parameter. A company has
// to switch the feed on; an account without it answers 404. An account with no open
// positions returns an empty <workzag-jobs/> element.
// The guide says there is no salary field; live feeds do carry an optional <salaryInformation>.
// https://developer.personio.de/reference/get_xml
import { z } from 'zod';
import { getText, parseFeed, type HttpClient } from './http';
import { isHostLabel, periodFrom, toNumber } from './mapping';
import type { AtsAdapter, RawJob } from './types';
import { clean, decodeEntities, firstMatch, joinLocations, remoteHintFrom, toIso } from './util';
import { oneOrMany, parseXml, xmlText } from './xml';

const text = xmlText.nullable().optional();

const position = z.object({
  id: xmlText,
  name: xmlText,
  office: text,
  additionalOffices: z
    .union([z.literal(''), z.object({ office: oneOrMany(xmlText).optional() })])
    .nullable()
    .optional(),
  department: text,
  employmentType: text,
  schedule: text,
  createdAt: text,
  jobDescriptions: z
    .union([
      z.literal(''),
      z.object({
        jobDescription: oneOrMany(z.object({ name: text, value: text })).optional(),
      }),
    ])
    .nullable()
    .optional(),
  salaryInformation: z
    .object({ min: text, max: text, currencyCode: text, type: text })
    .nullable()
    .optional(),
});

const feed = z.object({
  // An empty element parses to an empty string.
  'workzag-jobs': z.union([z.literal(''), z.object({ position: oneOrMany(position).optional() })]),
});

const DETECT = [/\/\/([A-Za-z0-9-]+)\.jobs\.personio\.(?:de|com)/i];

type Position = z.infer<typeof position>;

function buildDescription(p: Position): string {
  const sections = typeof p.jobDescriptions === 'object' ? p.jobDescriptions?.jobDescription : [];
  return (sections ?? [])
    .filter((s) => s.value?.trim())
    .map((s) => (s.name ? `<h3>${s.name}</h3>\n${s.value}` : (s.value ?? '')))
    .join('\n');
}

export function createPersonioAdapter(http: HttpClient): AtsAdapter {
  return {
    ats: 'personio',

    async fetchJobs(slug) {
      if (!isHostLabel(slug)) return null;
      const host = `https://${slug}.jobs.personio.de`;
      const body = await getText(http, `${host}/xml?language=en`);
      if (body === null) return null;
      const root = parseFeed('personio', feed, parseXml('personio', body))['workzag-jobs'];
      const positions = root === '' ? [] : (root.position ?? []);

      return positions.map((p): RawJob => {
        const extra = typeof p.additionalOffices === 'object' ? p.additionalOffices?.office : [];
        const location = joinLocations(
          [p.office, ...(extra ?? [])].map((o) => o && decodeEntities(o)),
        );
        // The parser leaves numeric entities such as &#039; alone.
        const title = decodeEntities(p.name).trim();
        const salary = p.salaryInformation;
        return {
          sourceId: p.id,
          title,
          descriptionHtml: buildDescription(p),
          locationText: location,
          remoteHint: remoteHintFrom(location, title),
          department: clean(p.department && decodeEntities(p.department)),
          employmentType: clean([p.employmentType, p.schedule].filter(Boolean).join(', ')),
          salaryText: null,
          salaryMin: toNumber(salary?.min),
          salaryMax: toNumber(salary?.max),
          salaryCurrency: clean(salary?.currencyCode),
          salaryPeriod: salary ? periodFrom(salary.type) : null,
          applyUrl: `${host}/job/${encodeURIComponent(p.id)}?language=en`,
          postedAt: toIso(p.createdAt),
        };
      });
    },

    detect(urlOrHtml) {
      return firstMatch(urlOrHtml, DETECT, ['www']);
    },
  };
}
