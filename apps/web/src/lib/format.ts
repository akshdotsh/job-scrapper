// Display helpers for jobs. Server-side only (imports the db package for currency rates);
// client components receive the finished strings.
import { convertCurrency, PERIODS_PER_YEAR } from '@branchroles/db';

const SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  INR: '₹',
  CAD: 'CA$',
  AUD: 'A$',
  SGD: 'S$',
  JPY: '¥',
};

const PROVIDER_NAMES: Record<string, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  smartrecruiters: 'SmartRecruiters',
  personio: 'Personio',
  recruitee: 'Recruitee',
  workday: 'Workday',
  bamboohr: 'BambooHR',
  teamtailor: 'Teamtailor',
  breezy: 'Breezy',
  rippling: 'Rippling',
  pinpoint: 'Pinpoint',
  remoteok: 'Remote OK',
  jobicy: 'Jobicy',
  arbeitnow: 'Arbeitnow',
  weworkremotely: 'We Work Remotely',
  yc: 'Y Combinator',
  custom: 'Careers page',
};

export function providerLabel(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

function trimNumber(n: number, digits = 1): string {
  return n.toFixed(digits).replace(/\.0+$/, '');
}

/** 2800000 INR -> "28", 120000 USD -> "120k". */
function compact(amount: number, currency: string): { text: string; unit: string } {
  if (currency === 'INR') {
    if (amount >= 100_000) return { text: trimNumber(amount / 100_000), unit: ' LPA' };
    return { text: Math.round(amount).toLocaleString('en-IN'), unit: '' };
  }
  if (amount >= 1_000_000) return { text: `${trimNumber(amount / 1_000_000, 2)}M`, unit: '' };
  if (amount >= 10_000) return { text: `${trimNumber(amount / 1000)}k`, unit: '' };
  return { text: Math.round(amount).toLocaleString('en-US'), unit: '' };
}

function range(min: number | null, max: number | null, currency: string): string | null {
  const symbol = SYMBOLS[currency] ?? `${currency} `;
  const lo = min ?? max;
  const hi = max ?? min;
  if (lo === null || hi === null) return null;
  const a = compact(lo, currency);
  const b = compact(hi, currency);
  if (lo === hi) return `${symbol}${a.text}${a.unit}`;
  // "₹28 to 40 LPA": the unit is said once when both ends share it.
  if (a.unit && a.unit === b.unit) return `${symbol}${a.text} to ${b.text}${b.unit}`;
  return `${symbol}${a.text}${a.unit} to ${symbol}${b.text}${b.unit}`;
}

export interface SalaryFields {
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryText?: string | null;
}

const PERIOD_WORDS: Record<string, string> = {
  year: 'a year',
  month: 'a month',
  week: 'a week',
  day: 'a day',
  hour: 'an hour',
};

/** The salary from parsed figures: "₹28 to 40 LPA", "$120k to $160k a year". Null when unknown. */
export function formatSalary(job: SalaryFields): string | null {
  if (!job.salaryCurrency || (job.salaryMin === null && job.salaryMax === null)) return null;
  const currency = job.salaryCurrency.toUpperCase();
  const period = job.salaryPeriod ?? 'year';
  const amount = range(job.salaryMin, job.salaryMax, currency);
  if (!amount) return null;
  if (currency === 'INR' && period === 'year') return amount;
  return `${amount} ${PERIOD_WORDS[period] ?? `per ${period}`}`;
}

/** The salary as the company wrote it when we have that, else the parsed figures. */
export function salaryAsWritten(job: SalaryFields): string {
  const written = job.salaryText?.trim();
  if (written) return written.length > 80 ? `${written.slice(0, 77)}...` : written;
  return formatSalary(job) ?? 'Salary not listed';
}

/** Short form for lists and chips. */
export function salaryShort(job: SalaryFields): string {
  return formatSalary(job) ?? 'Salary not listed';
}

/**
 * The salary as a yearly figure in another currency (INR by default), for postings that pay
 * in something else. Null when there is no salary, it is already in that currency, or a rate
 * is missing. The rates are static estimates, hence "about".
 */
export function salaryConverted(job: SalaryFields, to = 'INR'): string | null {
  if (!job.salaryCurrency || (job.salaryMin === null && job.salaryMax === null)) return null;
  const from = job.salaryCurrency.toUpperCase();
  if (from === to) return null;
  const perYear = PERIODS_PER_YEAR[job.salaryPeriod ?? 'year'] ?? 1;
  const convert = (amount: number | null) =>
    amount === null ? null : convertCurrency(amount * perYear, from, to);
  const lo = convert(job.salaryMin);
  const hi = convert(job.salaryMax);
  if (lo === null && hi === null) return null;
  const text = range(lo, hi, to);
  if (!text) return null;
  return `About ${text}${to === 'INR' ? '' : ' a year'}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "3h ago" for lists. */
export function agoShort(date: Date, now: Date = new Date()): string {
  const ms = Math.max(0, now.getTime() - date.getTime());
  if (ms < MINUTE) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}

/** "3 hours ago" for sentences. */
export function agoLong(date: Date, now: Date = new Date()): string {
  const ms = Math.max(0, now.getTime() - date.getTime());
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (ms < MINUTE) return 'just now';
  if (ms < HOUR) return say(Math.floor(ms / MINUTE), 'minute');
  if (ms < DAY) return say(Math.floor(ms / HOUR), 'hour');
  return say(Math.floor(ms / DAY), 'day');
}

/** "checked 3h ago", from last_seen_at. */
export function checkedAgo(lastSeenAt: Date, now: Date = new Date()): string {
  return `checked ${agoShort(lastSeenAt, now)}`;
}

/** "today", "1 day ago", "4 days ago", then a date. */
export function postedLabel(date: Date | null, now: Date = new Date()): string {
  if (!date) return 'date not given';
  const days = Math.floor(Math.max(0, now.getTime() - date.getTime()) / DAY);
  if (days === 0) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 60) return `${days} days ago`;
  return formatDate(date);
}

export function formatDate(date: Date | null): string {
  if (!date) return '';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Ghost-job label: the posting has been open for 60 days or more. */
export function isOpenLong(firstSeenAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - firstSeenAt.getTime() >= 60 * DAY;
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function countryName(code: string): string {
  try {
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

function listCountries(codes: string[], max = 4): string {
  const names = codes.map(countryName);
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

const REMOTE_SCOPES = ['worldwide', 'region', 'country'];

export function isRemote(scope: string): boolean {
  return REMOTE_SCOPES.includes(scope);
}

/** The work-type chip: "Worldwide remote", "Remote in India", "Hybrid", "On-site". */
export function remoteLabel(scope: string, countries: string[] = []): string | null {
  switch (scope) {
    case 'worldwide':
      return 'Worldwide remote';
    case 'region':
      return 'Remote, region';
    case 'country':
      return countries.length === 1 ? `Remote in ${countryName(countries[0]!)}` : 'Remote';
    case 'hybrid':
      return 'Hybrid';
    case 'onsite':
      return 'On-site';
    default:
      return null;
  }
}

/** One word for list rows: "remote", "hybrid", "on-site". */
export function remoteWord(scope: string): string | null {
  if (isRemote(scope)) return 'remote';
  if (scope === 'hybrid') return 'hybrid';
  if (scope === 'onsite') return 'on-site';
  return null;
}

export interface HiringFields {
  remoteScope: string;
  countries: string[];
  countryLimit: string[];
}

/** Who can take the job, from remote_scope, countries and the country-limit flag. */
export function hiresFrom(job: HiringFields): string {
  if (job.countryLimit.length > 0) return `${listCountries(job.countryLimit)} only`;
  if (job.remoteScope === 'worldwide') return 'Any country';
  if (isRemote(job.remoteScope)) {
    return job.countries.length > 0 ? listCountries(job.countries) : 'Not stated';
  }
  if (job.countries.length > 0) {
    const where = listCountries(job.countries);
    if (job.remoteScope === 'hybrid') return `${where} (hybrid)`;
    if (job.remoteScope === 'onsite') return `${where} (on-site)`;
    return where;
  }
  return 'Not stated';
}

const SENIORITY_LABELS: Record<string, string> = {
  intern: 'Internship',
  junior: 'Entry level',
  mid: 'Associate',
  senior: 'Mid-senior level',
  lead: 'Director',
};

export function seniorityLabel(seniority: string | null): string | null {
  return seniority ? (SENIORITY_LABELS[seniority] ?? null) : null;
}

export function experienceLabel(minYears: number | null, maxYears: number | null): string {
  if (minYears !== null && maxYears !== null) {
    return minYears === maxYears ? `${minYears} years` : `${minYears} to ${maxYears} years`;
  }
  if (minYears !== null) return `${minYears}+ years`;
  if (maxYears !== null) return `Up to ${maxYears} years`;
  return 'Not stated';
}

export function visaLabel(job: { visaSponsorship: boolean | null; remoteScope: string }): string {
  if (job.visaSponsorship === true) return 'Sponsorship offered';
  if (job.visaSponsorship === false) return 'No sponsorship';
  if (job.remoteScope === 'worldwide') return 'Not needed, remote';
  return 'Not stated';
}

export interface SourceFields {
  attribution: string | null;
  provider: string;
  sourceKind: string;
  companyName: string;
}

/** "Kestrel Labs careers page (Ashby)", or "Via Remote OK" when the board needs credit. */
export function sourceLine(job: SourceFields): string {
  if (job.attribution) return `Via ${job.attribution}`;
  if (job.sourceKind === 'board') return `Via ${providerLabel(job.provider)}`;
  if (job.sourceKind === 'ats') {
    return `${job.companyName} careers page (${providerLabel(job.provider)})`;
  }
  return `${job.companyName} careers page`;
}

export function categoryLabel(category: string | null): string {
  if (!category) return 'Other';
  return category
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function employmentLabel(type: string | null): string | null {
  if (!type) return null;
  const clean = type.replace(/[_-]+/g, ' ').trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'full time' || clean === 'fulltime') return 'Full-time';
  if (clean === 'part time' || clean === 'parttime') return 'Part-time';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/** "Koramangala, Bengaluru" when we have text, else the geocoded city. */
export function placeLabel(job: {
  locationText: string | null;
  city: string | null;
  remoteScope: string;
}): string {
  const text = job.locationText?.trim();
  if (text) return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  if (job.city) return job.city;
  return isRemote(job.remoteScope) ? 'Remote' : 'Location not given';
}

export function distanceLabel(distanceKm: number | null): string | null {
  if (distanceKm === null) return null;
  return distanceKm < 1 ? 'under 1 km away' : `${distanceKm} km away`;
}

export function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** First letter for the logo tile. */
export function initialOf(name: string): string {
  const match = name.trim().match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : '?';
}
