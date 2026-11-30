// The contract between sources and the rest of the system (docs/GUIDE.md "Data sources").

export const ATS_PROVIDERS = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
  'personio',
] as const;
export type AtsProvider = (typeof ATS_PROVIDERS)[number];

export type SalaryPeriod = 'year' | 'month' | 'week' | 'day' | 'hour';
export type WorkplaceType = 'remote' | 'hybrid' | 'onsite';

export interface RawJob {
  sourceId: string; // the ATS's own job id
  title: string;
  descriptionHtml: string;
  locationText: string; // as written by the company
  remoteHint: boolean | null;
  department: string | null;
  employmentType: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  applyUrl: string; // the company's own posting
  postedAt: string | null; // ISO date

  // Optional extras some sources provide. The normaliser uses them when present.
  salaryPeriod?: SalaryPeriod | null;
  workplaceType?: WorkplaceType | null;
  /** Country as given by the source: an ISO code or a country name. */
  countryHint?: string | null;
  /** Job boards list many employers, so each job names its own. */
  company?: { name: string; website: string | null; logoUrl?: string | null } | null;
  tags?: string[];
}

/** One of the seven first-wave ATS platforms: slug in, jobs out. */
export interface AtsAdapter {
  ats: AtsProvider;
  // Returns null when the slug does not exist (404), throws on any other failure.
  fetchJobs(slug: string): Promise<RawJob[] | null>;
  // Turns a careers-page URL or HTML into a slug, or null when it is not this ATS.
  detect(urlOrHtml: string): string | null;
}

export type SourceKind = 'ats' | 'board' | 'custom';

/** How a row of the `sources` table identifies what to fetch. */
export interface SourceRef {
  slug: string | null;
  url: string | null;
}

/**
 * The general form every source implements, including ones that need a full URL (Workday),
 * job boards with no slug at all, and custom careers pages.
 */
export interface SourceAdapter {
  provider: string;
  kind: SourceKind;
  /** Credit line the source's terms require, e.g. 'Remote OK'. Null for company ATS boards. */
  attribution: string | null;
  // Returns null when the source does not exist (404), throws on any other failure.
  fetch(ref: SourceRef): Promise<RawJob[] | null>;
  // Finds this source in a careers-page URL or HTML.
  detect?(urlOrHtml: string): SourceRef | null;
}
