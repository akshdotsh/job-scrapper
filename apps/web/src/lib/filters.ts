// The filter bar's model, built on the server: every option already carries the URL it leads
// to, so the client pills only open and close menus.
import {
  DISTANCE_OPTIONS,
  EXPERIENCE_OPTIONS,
  LEVEL_OPTIONS,
  POSTED_OPTIONS,
  REMOTE_OPTIONS,
  filtersToParams,
  type JobFilters,
} from '@branchroles/db';
import { categoryLabel, countryName, providerLabel } from './format';
import { pillUrl, type Params } from './urls';

export const POSTED_LABELS: Record<(typeof POSTED_OPTIONS)[number], string> = {
  '24h': 'Past 24 hours',
  week: 'Past week',
  month: 'Past month',
};

export const LEVEL_LABELS: Record<(typeof LEVEL_OPTIONS)[number], string> = {
  internship: 'Internship',
  entry: 'Entry level',
  associate: 'Associate',
  'mid-senior': 'Mid-senior level',
  director: 'Director',
};

export const EXPERIENCE_LABELS: Record<(typeof EXPERIENCE_OPTIONS)[number], string> = {
  '0-1': '0 to 1 years',
  '1-3': '1 to 3 years',
  '3-5': '3 to 5 years',
  '5-8': '5 to 8 years',
  '8+': '8+ years',
};

export const REMOTE_LABELS: Record<(typeof REMOTE_OPTIONS)[number], string> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'On-site',
};

export const SALARY_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'SGD'] as const;

/** Quick picks in the Salary menu, as in the design: annual INR. */
export const SALARY_PRESETS = [
  { label: '₹10 LPA and up', min: 1_000_000 },
  { label: '₹20 LPA and up', min: 2_000_000 },
  { label: '₹40 LPA and up', min: 4_000_000 },
];

export function salaryFilterLabel(min: number, currency: string): string {
  if (currency === 'INR') {
    if (min >= 100_000) {
      return `₹${(min / 100_000).toFixed(1).replace(/\.0$/, '')} LPA and up`;
    }
    return `₹${min.toLocaleString('en-IN')} and up`;
  }
  const symbol = { USD: '$', EUR: '€', GBP: '£' }[currency] ?? `${currency} `;
  const amount = min >= 10_000 ? `${Math.round(min / 1000)}k` : min.toLocaleString('en-US');
  return `${symbol}${amount} and up`;
}

export interface PillOption {
  label: string;
  href: string;
  selected: boolean;
}

export interface PillModel {
  id: 'posted' | 'level' | 'exp' | 'remote' | 'km';
  /** The filter's name, shown in the menu and on the pill while nothing is chosen. */
  name: string;
  /** What the pill shows: the chosen value, or the name. */
  label: string;
  active: boolean;
  options: PillOption[];
}

function choicePill<T extends string>(
  basePath: string,
  params: Params,
  id: PillModel['id'],
  name: string,
  anyLabel: string,
  options: readonly T[],
  labels: Record<T, string>,
): PillModel {
  const current = params[id];
  const chosen = options.find((o) => o === current);
  return {
    id,
    name,
    label: chosen ? labels[chosen] : name,
    active: chosen !== undefined,
    options: [
      { label: anyLabel, href: pillUrl(basePath, params, { [id]: null }), selected: !chosen },
      ...options.map((o) => ({
        label: labels[o],
        href: pillUrl(basePath, params, { [id]: o }),
        selected: o === chosen,
      })),
    ],
  };
}

/** The simple one-choice pills. City, Salary and All filters have their own menus. */
export function buildPills(
  basePath: string,
  filters: JobFilters,
): Record<PillModel['id'], PillModel> {
  const params = filtersToParams(filters);
  const km = filters.km;
  return {
    posted: choicePill(
      basePath,
      params,
      'posted',
      'Date posted',
      'Any time',
      POSTED_OPTIONS,
      POSTED_LABELS,
    ),
    level: choicePill(
      basePath,
      params,
      'level',
      'Experience level',
      'Any level',
      LEVEL_OPTIONS,
      LEVEL_LABELS,
    ),
    exp: choicePill(
      basePath,
      params,
      'exp',
      'Experience',
      'Any experience',
      EXPERIENCE_OPTIONS,
      EXPERIENCE_LABELS,
    ),
    remote: choicePill(
      basePath,
      params,
      'remote',
      'Remote',
      'Any work type',
      REMOTE_OPTIONS,
      REMOTE_LABELS,
    ),
    km: {
      id: 'km',
      name: 'Distance',
      label: km ? `Within ${km} km` : 'Distance',
      active: km !== undefined,
      options: [
        { label: 'Any distance', href: pillUrl(basePath, params, { km: null }), selected: !km },
        ...DISTANCE_OPTIONS.map((d) => ({
          label: `Within ${d} km`,
          href: pillUrl(basePath, params, { km: String(d) }),
          selected: d === km,
        })),
      ],
    },
  };
}

/** How many of the "All filters" panel's filters are on. */
export function moreFilterCount(f: JobFilters): number {
  return [f.company, f.category, f.yc, f.visa, f.source, f.hiresFrom, f.fresh, f.country].filter(
    Boolean,
  ).length;
}

/** Active filters as short phrases, for the results header and saved searches. */
export function filterSummary(f: JobFilters, cityName?: string | null): string[] {
  const parts: string[] = [];
  if (f.posted) parts.push(POSTED_LABELS[f.posted].toLowerCase());
  if (f.level) parts.push(LEVEL_LABELS[f.level].toLowerCase());
  if (f.exp) parts.push(`${EXPERIENCE_LABELS[f.exp]} experience`);
  if (f.remote) parts.push(REMOTE_LABELS[f.remote].toLowerCase());
  if (f.km && (f.city || f.near)) {
    parts.push(`within ${f.km} km${f.city ? '' : ' of you'}`);
  }
  if (f.salaryMin) parts.push(salaryFilterLabel(f.salaryMin, f.currency ?? 'USD'));
  if (f.country) parts.push(`located in ${countryName(f.country)}`);
  if (f.hiresFrom) parts.push(`hires from ${countryName(f.hiresFrom)}`);
  if (f.category) parts.push(categoryLabel(f.category).toLowerCase());
  if (f.company) parts.push(`company ${f.company}`);
  if (f.source) parts.push(`source ${providerLabel(f.source)}`);
  if (f.skill) parts.push(`skill ${f.skill}`);
  if (f.yc) parts.push('YC only');
  if (f.visa) parts.push('visa sponsorship');
  if (f.fresh) parts.push('open under 60 days');
  // The city is named in the heading; it only appears here for callers without one.
  if (cityName === undefined && f.city) parts.push(`city ${f.city}`);
  return parts;
}

/** "Backend engineer in Bengaluru" */
export function searchHeading(f: JobFilters, cityName?: string | null): string {
  const what = f.q ? f.q.charAt(0).toUpperCase() + f.q.slice(1) : 'All jobs';
  if (cityName) return `${what} in ${cityName}`;
  if (f.near && f.km) return `${what} near you`;
  return what;
}

/** A name for a saved search made from the current filters. */
export function searchName(f: JobFilters, cityName?: string | null): string {
  const heading = searchHeading(f, cityName);
  const extras = filterSummary(f, cityName ?? null).slice(0, 3);
  return extras.length > 0 ? `${heading}: ${extras.join(', ')}` : heading;
}

/** Countries offered in the "Hires from" select. Any ISO code typed in the URL also works. */
export const HIRES_FROM_COUNTRIES = [
  'IN',
  'US',
  'GB',
  'CA',
  'DE',
  'NL',
  'FR',
  'ES',
  'IE',
  'PL',
  'PT',
  'SE',
  'CH',
  'AE',
  'SG',
  'AU',
  'NZ',
  'JP',
  'BR',
  'MX',
  'ZA',
  'IL',
] as const;
