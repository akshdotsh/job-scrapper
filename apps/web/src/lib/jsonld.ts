// schema.org JobPosting for job pages.
import { isRemote } from './format';

export interface JsonLdJob {
  publicId: string;
  title: string;
  descriptionHtml: string;
  companyName: string;
  companyWebsite: string | null;
  companyLogoUrl: string | null;
  city: string | null;
  locationText: string | null;
  countries: string[];
  countryLimit: string[];
  remoteScope: string;
  employmentType: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  postedAt: Date | null;
  firstSeenAt: Date;
  closedAt: Date | null;
}

const UNIT_TEXT: Record<string, string> = {
  year: 'YEAR',
  month: 'MONTH',
  week: 'WEEK',
  day: 'DAY',
  hour: 'HOUR',
};

const EMPLOYMENT_TYPES: Record<string, string> = {
  'full-time': 'FULL_TIME',
  'full time': 'FULL_TIME',
  fulltime: 'FULL_TIME',
  full_time: 'FULL_TIME',
  'part-time': 'PART_TIME',
  'part time': 'PART_TIME',
  parttime: 'PART_TIME',
  part_time: 'PART_TIME',
  contract: 'CONTRACTOR',
  contractor: 'CONTRACTOR',
  temporary: 'TEMPORARY',
  intern: 'INTERN',
  internship: 'INTERN',
};

export function buildJobPostingJsonLd(job: JsonLdJob, pageUrl: string): Record<string, unknown> {
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: job.descriptionHtml,
    datePosted: (job.postedAt ?? job.firstSeenAt).toISOString(),
    url: pageUrl,
    identifier: { '@type': 'PropertyValue', name: job.companyName, value: job.publicId },
    hiringOrganization: {
      '@type': 'Organization',
      name: job.companyName,
      ...(job.companyWebsite ? { sameAs: job.companyWebsite } : {}),
      ...(job.companyLogoUrl ? { logo: job.companyLogoUrl } : {}),
    },
    directApply: false,
  };

  if (job.closedAt) data.validThrough = job.closedAt.toISOString();

  const employment = job.employmentType
    ? EMPLOYMENT_TYPES[job.employmentType.trim().toLowerCase()]
    : undefined;
  if (employment) data.employmentType = employment;

  if (isRemote(job.remoteScope)) {
    data.jobLocationType = 'TELECOMMUTE';
    const allowed = job.countryLimit.length > 0 ? job.countryLimit : job.countries;
    if (allowed.length > 0) {
      data.applicantLocationRequirements = allowed.map((code) => ({
        '@type': 'Country',
        name: code,
      }));
    }
  } else {
    const address: Record<string, unknown> = { '@type': 'PostalAddress' };
    const locality = job.city ?? job.locationText;
    if (locality) address.addressLocality = locality;
    if (job.countries[0]) address.addressCountry = job.countries[0];
    data.jobLocation = { '@type': 'Place', address };
  }

  if (job.salaryCurrency && (job.salaryMin !== null || job.salaryMax !== null)) {
    const value: Record<string, unknown> = {
      '@type': 'QuantitativeValue',
      unitText: UNIT_TEXT[job.salaryPeriod ?? 'year'] ?? 'YEAR',
    };
    if (job.salaryMin !== null && job.salaryMax !== null && job.salaryMin !== job.salaryMax) {
      value.minValue = job.salaryMin;
      value.maxValue = job.salaryMax;
    } else {
      value.value = job.salaryMin ?? job.salaryMax;
    }
    data.baseSalary = {
      '@type': 'MonetaryAmount',
      currency: job.salaryCurrency.toUpperCase(),
      value,
    };
  }

  return data;
}

/**
 * JSON for a <script type="application/ld+json">. Descriptions hold HTML, so "<" is escaped:
 * a "</script>" inside a description must not end the script element.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .split(String.fromCharCode(0x2028))
    .join('\\u2028')
    .split(String.fromCharCode(0x2029))
    .join('\\u2029');
}
