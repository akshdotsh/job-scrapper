// Contract of the normaliser (docs/GUIDE.md "Normalisation"). The sync pipeline depends on
// exactly these shapes, so change them only together with apps/worker.
import type { RawJob } from '@branchroles/adapters';

export type RemoteScope = 'worldwide' | 'region' | 'country' | 'hybrid' | 'onsite' | 'unknown';
export type Seniority = 'intern' | 'junior' | 'mid' | 'senior' | 'lead';
export type StoredSalaryPeriod = 'year' | 'month' | 'hour';

export const CATEGORIES = [
  'engineering',
  'data',
  'design',
  'product',
  'marketing',
  'sales',
  'support',
  'operations',
  'finance',
  'people',
  'legal',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** One place a job can be done from, as parsed from the location text. */
export interface ParsedLocation {
  /** City name as written, e.g. 'Bengaluru'. Null when only a country or region is known. */
  city: string | null;
  /** ISO 3166-1 alpha-2 code. Null when it could not be decided. */
  country: string | null;
}

/** Fields the rules could not settle. The LLM fallback is asked only about these. */
export type UnresolvedField = 'location' | 'remoteScope' | 'category' | 'limits' | 'years';

export interface NormalizedJob {
  title: string;
  /** Sanitised HTML: headings, lists, links and bold only; no scripts, styles or trackers. */
  descriptionHtml: string;
  descriptionText: string;
  locationText: string | null;
  locations: ParsedLocation[];
  /** Distinct ISO codes from `locations`. */
  countries: string[];
  remoteScope: RemoteScope;
  category: Category | null;
  seniority: Seniority;
  employmentType: string | null;
  department: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: StoredSalaryPeriod | null;
  salaryText: string | null;
  techTags: string[];
  /** true = sponsorship offered, false = explicitly not offered, null = not stated. */
  visaSponsorship: boolean | null;
  /** ISO codes the posting restricts hiring to ("US only"). Empty = no stated limit. */
  countryLimit: string[];
  /** The quoted phrase behind visaSponsorship / countryLimit. */
  limitEvidence: string | null;
  minYears: number | null;
  maxYears: number | null;
  /**
   * Email addresses found in the description. They are removed from descriptionHtml/Text
   * (no personal data on pages) and handed to the private contacts table instead.
   */
  contactEmails: string[];
  /** sha256 of title, description, location and salary: detects edits. */
  contentHash: string;
  unresolved: UnresolvedField[];
}

/** What the LLM may answer for one job. Every field is optional: it fills only what it knows. */
export interface LlmJobAnswer {
  locations?: ParsedLocation[];
  remoteScope?: RemoteScope;
  category?: Category;
  visaSponsorship?: boolean | null;
  countryLimit?: string[];
  limitEvidence?: string | null;
  minYears?: number | null;
  maxYears?: number | null;
}

export interface LlmJobQuestion {
  title: string;
  locationText: string | null;
  /** First 1,500 characters of the plain-text description. */
  excerpt: string;
  unresolved: UnresolvedField[];
}

/** The LLM fallback. The default implementation is a no-op that answers nothing. */
export interface LlmFallback {
  classify(question: LlmJobQuestion): Promise<LlmJobAnswer>;
}

/** Cache for LLM answers, keyed by content_hash, so an unchanged job is never classified twice. */
export interface LlmAnswerCache {
  get(contentHash: string): Promise<LlmJobAnswer | undefined>;
  set(contentHash: string, answer: LlmJobAnswer): Promise<void>;
}

export interface DedupeInput {
  /** Company domain, e.g. 'acme.com'. Falls back to the company name when null. */
  companyDomain: string | null;
  companyName: string;
  title: string;
  /** First ISO country of the job, or null. */
  primaryCountry: string | null;
}

export type { RawJob };
