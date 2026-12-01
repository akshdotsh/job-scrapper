import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  agoLong,
  agoShort,
  checkedAgo,
  experienceLabel,
  formatSalary,
  hiresFrom,
  isOpenLong,
  postedLabel,
  remoteLabel,
  salaryAsWritten,
  salaryConverted,
  salaryShort,
  sourceLine,
  visaLabel,
} from '../src/lib/format';
import { buildJobPostingJsonLd, serializeJsonLd, type JsonLdJob } from '../src/lib/jsonld';
import {
  dataDir,
  resolveScreenshotPath,
  screenshotCandidates,
  screenshotsDir,
} from '../src/lib/paths';
import {
  RESUME_MAX_BYTES,
  checkResume,
  profileToFormValues,
  readProfileForm,
  validateProfileForm,
} from '../src/lib/profile-form';
import { closedLongAgo } from '../src/lib/queries/job';
import { openJobsDrop } from '../src/lib/queries/health';
import { toDate } from '../src/lib/queries/rows';
import { contactEmail, siteUrl } from '../src/lib/site';

const NOW = new Date('2026-11-30T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const salary = (
  min: number | null,
  max: number | null,
  currency: string | null,
  period = 'year',
) => ({
  salaryMin: min,
  salaryMax: max,
  salaryCurrency: currency,
  salaryPeriod: period,
});

describe('salary', () => {
  it('writes Indian salaries in LPA', () => {
    expect(formatSalary(salary(2_800_000, 4_000_000, 'INR'))).toBe('₹28 to 40 LPA');
    expect(formatSalary(salary(1_250_000, 1_250_000, 'INR'))).toBe('₹12.5 LPA');
    expect(formatSalary(salary(null, 4_500_000, 'INR'))).toBe('₹45 LPA');
  });

  it('writes other currencies in thousands with the period', () => {
    expect(formatSalary(salary(120_000, 160_000, 'USD'))).toBe('$120k to $160k a year');
    expect(formatSalary(salary(95_000, 120_000, 'EUR'))).toBe('€95k to €120k a year');
    expect(formatSalary(salary(60, 80, 'USD', 'hour'))).toBe('$60 to $80 an hour');
    expect(formatSalary(salary(50_000, 70_000, 'INR', 'month'))).toBe('₹50,000 to ₹70,000 a month');
  });

  it('says so when there is no salary', () => {
    expect(formatSalary(salary(null, null, 'USD'))).toBeNull();
    expect(formatSalary(salary(100_000, 120_000, null))).toBeNull();
    expect(salaryShort(salary(null, null, null))).toBe('Salary not listed');
  });

  it('prefers the text the company wrote', () => {
    expect(
      salaryAsWritten({ ...salary(120_000, 160_000, 'USD'), salaryText: '$120K - $160K + equity' }),
    ).toBe('$120K - $160K + equity');
    expect(salaryAsWritten({ ...salary(120_000, 160_000, 'USD'), salaryText: '  ' })).toBe(
      '$120k to $160k a year',
    );
  });

  it('converts foreign salaries to yearly INR and leaves INR alone', () => {
    // Default rates: 1 USD = 1 / 0.012 INR.
    expect(salaryConverted(salary(120_000, 160_000, 'USD'))).toBe('About ₹100 to 133.3 LPA');
    expect(salaryConverted(salary(60, 60, 'USD', 'hour'))).toBe('About ₹104 LPA');
    expect(salaryConverted(salary(2_800_000, 4_000_000, 'INR'))).toBeNull();
    expect(salaryConverted(salary(null, null, 'USD'))).toBeNull();
    expect(salaryConverted(salary(100, 200, 'XXX'))).toBeNull();
  });
});

describe('freshness', () => {
  it('says how long ago a job was checked', () => {
    expect(checkedAgo(ago(3 * HOUR), NOW)).toBe('checked 3h ago');
    expect(agoShort(ago(20_000), NOW)).toBe('just now');
    expect(agoShort(ago(45 * 60_000), NOW)).toBe('45m ago');
    expect(agoShort(ago(2 * DAY + HOUR), NOW)).toBe('2d ago');
    expect(agoLong(ago(2 * HOUR), NOW)).toBe('2 hours ago');
    expect(agoLong(ago(HOUR), NOW)).toBe('1 hour ago');
    expect(agoLong(ago(DAY), NOW)).toBe('1 day ago');
    // A clock that is slightly ahead never produces a negative age.
    expect(agoShort(new Date(NOW.getTime() + 5000), NOW)).toBe('just now');
  });

  it('labels posting dates', () => {
    expect(postedLabel(ago(2 * HOUR), NOW)).toBe('today');
    expect(postedLabel(ago(DAY + HOUR), NOW)).toBe('1 day ago');
    expect(postedLabel(ago(4 * DAY), NOW)).toBe('4 days ago');
    expect(postedLabel(ago(90 * DAY), NOW)).toBe('1 Sept 2026');
    expect(postedLabel(null, NOW)).toBe('date not given');
  });

  it('flags jobs open for 60 days or more', () => {
    expect(isOpenLong(ago(59 * DAY), NOW)).toBe(false);
    expect(isOpenLong(ago(60 * DAY), NOW)).toBe(true);
  });

  it('answers 410 only after 30 days closed', () => {
    expect(closedLongAgo(null, NOW)).toBe(false);
    expect(closedLongAgo(ago(29 * DAY), NOW)).toBe(false);
    expect(closedLongAgo(ago(31 * DAY), NOW)).toBe(true);
  });
});

describe('hires from', () => {
  const job = (remoteScope: string, countries: string[] = [], countryLimit: string[] = []) => ({
    remoteScope,
    countries,
    countryLimit,
  });

  it('reads the remote scope, the countries and the country limit', () => {
    expect(hiresFrom(job('worldwide'))).toBe('Any country');
    expect(hiresFrom(job('worldwide', [], ['US']))).toBe('United States only');
    expect(hiresFrom(job('country', ['IN']))).toBe('India');
    expect(hiresFrom(job('region', ['DE', 'FR', 'NL']))).toBe('Germany, France, Netherlands');
    expect(hiresFrom(job('region'))).toBe('Not stated');
    expect(hiresFrom(job('hybrid', ['IN']))).toBe('India (hybrid)');
    expect(hiresFrom(job('onsite', ['GB']))).toBe('United Kingdom (on-site)');
    expect(hiresFrom(job('unknown'))).toBe('Not stated');
    expect(hiresFrom(job('region', ['DE', 'FR', 'NL', 'ES', 'IT', 'PT']))).toBe(
      'Germany, France, Netherlands, Spain and 2 more',
    );
  });

  it('labels work type, experience, visa and source', () => {
    expect(remoteLabel('worldwide')).toBe('Worldwide remote');
    expect(remoteLabel('country', ['IN'])).toBe('Remote in India');
    expect(remoteLabel('hybrid')).toBe('Hybrid');
    expect(remoteLabel('unknown')).toBeNull();
    expect(experienceLabel(3, null)).toBe('3+ years');
    expect(experienceLabel(2, 5)).toBe('2 to 5 years');
    expect(experienceLabel(null, 2)).toBe('Up to 2 years');
    expect(experienceLabel(null, null)).toBe('Not stated');
    expect(visaLabel({ visaSponsorship: true, remoteScope: 'onsite' })).toBe('Sponsorship offered');
    expect(visaLabel({ visaSponsorship: false, remoteScope: 'onsite' })).toBe('No sponsorship');
    expect(visaLabel({ visaSponsorship: null, remoteScope: 'worldwide' })).toBe(
      'Not needed, remote',
    );
    expect(visaLabel({ visaSponsorship: null, remoteScope: 'hybrid' })).toBe('Not stated');
    const base = {
      companyName: 'Kestrel Labs',
      provider: 'ashby',
      sourceKind: 'ats',
      attribution: null,
    };
    expect(sourceLine(base)).toBe('Kestrel Labs careers page (Ashby)');
    expect(sourceLine({ ...base, provider: 'custom', sourceKind: 'custom' })).toBe(
      'Kestrel Labs careers page',
    );
    expect(
      sourceLine({ ...base, provider: 'remoteok', sourceKind: 'board', attribution: 'Remote OK' }),
    ).toBe('Via Remote OK');
  });
});

describe('JobPosting JSON-LD', () => {
  const base: JsonLdJob = {
    publicId: 'k3s7r9l2',
    title: 'Senior Backend Engineer',
    descriptionHtml: '<p>Build things.</p>',
    companyName: 'Kestrel Labs',
    companyWebsite: 'https://kestrel.example',
    companyLogoUrl: null,
    city: 'Bengaluru',
    locationText: 'Indiranagar, Bengaluru',
    countries: ['IN'],
    countryLimit: [],
    remoteScope: 'hybrid',
    employmentType: 'Full-time',
    salaryMin: 2_800_000,
    salaryMax: 4_000_000,
    salaryCurrency: 'INR',
    salaryPeriod: 'year',
    postedAt: new Date('2026-11-28T09:00:00Z'),
    firstSeenAt: new Date('2026-11-29T09:00:00Z'),
    closedAt: null,
  };
  const url = 'https://site.example/job/kestrel-labs/senior-backend-engineer-k3s7r9l2';

  it('describes an on-site or hybrid job with a place', () => {
    const data = buildJobPostingJsonLd(base, url);
    expect(data).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: 'Senior Backend Engineer',
      description: '<p>Build things.</p>',
      datePosted: '2026-11-28T09:00:00.000Z',
      url,
      employmentType: 'FULL_TIME',
      hiringOrganization: {
        '@type': 'Organization',
        name: 'Kestrel Labs',
        sameAs: 'https://kestrel.example',
      },
      jobLocation: {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: 'Bengaluru', addressCountry: 'IN' },
      },
      baseSalary: {
        '@type': 'MonetaryAmount',
        currency: 'INR',
        value: {
          '@type': 'QuantitativeValue',
          minValue: 2_800_000,
          maxValue: 4_000_000,
          unitText: 'YEAR',
        },
      },
    });
    expect(data).not.toHaveProperty('jobLocationType');
    expect(data).not.toHaveProperty('validThrough');
  });

  it('marks a remote job TELECOMMUTE with the countries it hires from', () => {
    const data = buildJobPostingJsonLd(
      { ...base, remoteScope: 'country', countries: ['IN'], salaryMin: null, salaryMax: null },
      url,
    );
    expect(data.jobLocationType).toBe('TELECOMMUTE');
    expect(data.applicantLocationRequirements).toEqual([{ '@type': 'Country', name: 'IN' }]);
    expect(data).not.toHaveProperty('jobLocation');
    expect(data).not.toHaveProperty('baseSalary');

    const worldwide = buildJobPostingJsonLd(
      { ...base, remoteScope: 'worldwide', countries: [] },
      url,
    );
    expect(worldwide.jobLocationType).toBe('TELECOMMUTE');
    expect(worldwide).not.toHaveProperty('applicantLocationRequirements');
  });

  it('adds validThrough once the job has closed, and falls back to first seen for the date', () => {
    const closedAt = new Date('2026-11-30T00:00:00Z');
    const data = buildJobPostingJsonLd({ ...base, postedAt: null, closedAt }, url);
    expect(data.validThrough).toBe('2026-11-30T00:00:00.000Z');
    expect(data.datePosted).toBe('2026-11-29T09:00:00.000Z');
  });

  it('gives a single figure as value, not a range', () => {
    const data = buildJobPostingJsonLd(
      { ...base, salaryMin: 150_000, salaryMax: null, salaryCurrency: 'usd' },
      url,
    );
    expect(data.baseSalary).toEqual({
      '@type': 'MonetaryAmount',
      currency: 'USD',
      value: { '@type': 'QuantitativeValue', unitText: 'YEAR', value: 150_000 },
    });
  });

  it('cannot break out of its script element', () => {
    const hostile = '</script><script>alert(1)</script><!-- & -->';
    const json = serializeJsonLd(
      buildJobPostingJsonLd({ ...base, title: hostile, descriptionHtml: `<p>${hostile}</p>` }, url),
    );
    expect(json).not.toContain('<');
    expect(json).not.toContain('>');
    expect(json).not.toContain('&');
    expect(json.toLowerCase()).not.toContain('</script');
    // Still the same data once parsed.
    expect((JSON.parse(json) as { title: string }).title).toBe(hostile);
    const separators = `a${String.fromCharCode(0x2028)}b${String.fromCharCode(0x2029)}c`;
    const escaped = serializeJsonLd({ text: separators });
    expect(escaped).not.toContain(String.fromCharCode(0x2028));
    expect(escaped).not.toContain(String.fromCharCode(0x2029));
    expect((JSON.parse(escaped) as { text: string }).text).toBe(separators);
  });
});

describe('screenshot path guard', () => {
  const root = path.resolve('/srv/branchroles');
  const data = path.join(root, 'data');
  const screenshots = path.join(data, 'screenshots');
  const dirs = { screenshots, data, root };

  it('finds the file the worker stored, relative to the repo root', () => {
    expect(resolveScreenshotPath('./data/screenshots/application-7.png', dirs)).toBe(
      path.join(screenshots, 'application-7.png'),
    );
    expect(resolveScreenshotPath('data/screenshots/application-7.png', dirs)).toBe(
      path.join(screenshots, 'application-7.png'),
    );
  });

  it('accepts an absolute path inside the directory, and bare names', () => {
    const inside = path.join(screenshots, 'application-7.png');
    expect(resolveScreenshotPath(inside, dirs)).toBe(inside);
    expect(resolveScreenshotPath('application-7.png', dirs)).toBe(inside);
    expect(resolveScreenshotPath('screenshots/sub/a.jpg', dirs)).toBe(
      path.join(screenshots, 'sub', 'a.jpg'),
    );
  });

  it('rejects path traversal', () => {
    expect(resolveScreenshotPath('../resume.png', dirs)).toBeNull();
    expect(resolveScreenshotPath('../../../etc/passwd.png', dirs)).toBeNull();
    expect(resolveScreenshotPath('data/screenshots/../../.env.png', dirs)).toBeNull();
    expect(resolveScreenshotPath('data/screenshots/../secret.png', dirs)).toBeNull();
    expect(resolveScreenshotPath(path.join(data, 'resume.png'), dirs)).toBeNull();
    expect(resolveScreenshotPath(path.resolve('/etc/shadow.png'), dirs)).toBeNull();
    expect(resolveScreenshotPath(`${screenshots}-evil/a.png`, dirs)).toBeNull();
    expect(
      screenshotCandidates('..\\..\\windows\\win.png', dirs).every((c) =>
        c.startsWith(screenshots + path.sep),
      ),
    ).toBe(true);
  });

  it('rejects files that are not images, the directory itself, and odd input', () => {
    expect(resolveScreenshotPath('data/screenshots/application-7.html', dirs)).toBeNull();
    expect(resolveScreenshotPath(path.join(data, 'resume.pdf'), dirs)).toBeNull();
    expect(resolveScreenshotPath(screenshots, dirs)).toBeNull();
    expect(resolveScreenshotPath('', dirs)).toBeNull();
    expect(resolveScreenshotPath(`a${String.fromCharCode(0)}.png`, dirs)).toBeNull();
  });

  it('resolves DATA_DIR from the repo root', () => {
    expect(dataDir({}, root)).toBe(data);
    expect(dataDir({ DATA_DIR: './private' }, root)).toBe(path.join(root, 'private'));
    const absolute = path.resolve('/var/lib/branchroles');
    expect(dataDir({ DATA_DIR: absolute }, root)).toBe(absolute);
    expect(screenshotsDir(data)).toBe(screenshots);
  });
});

describe('profile form', () => {
  const form = (entries: [string, string][]) => {
    const data = new FormData();
    for (const [key, value] of entries) data.append(key, value);
    return data;
  };
  const valid: [string, string][] = [
    ['fullName', 'Asha Rao'],
    ['email', 'asha@example.com'],
    ['yearsOfExperience', '4'],
    ['skills', 'Go, PostgreSQL\nKubernetes, go'],
    ['project_name', 'Ledger'],
    ['project_summary', 'Cut settlement time from 2 days to 4 hours.'],
    ['project_url', ''],
    ['project_name', ''],
    ['project_summary', ''],
    ['project_url', ''],
    ['locations', 'Bengaluru\nRemote'],
    ['country', 'in'],
    ['roles', 'backend engineer, platform engineer'],
    ['minSalary', '2,500,000'],
    ['salaryCurrency', 'inr'],
    ['cityId', '1277333'],
    ['cityId', '1277333'],
    ['distanceKm', '30'],
    ['remote', 'any'],
    ['avoidCompanies', 'Globex\nInitech'],
    ['sampleEmail', 'Hello, I read your post about ledgers.'],
    ['sampleEmail', ''],
    ['sampleEmail', ''],
  ];

  it('turns the form into validated profile data', () => {
    const result = validateProfileForm(readProfileForm(form(valid)), [
      { question: 'Notice period?', answer: '30 days' },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.profile).toMatchObject({
      fullName: 'Asha Rao',
      yearsOfExperience: 4,
      skills: ['Go', 'PostgreSQL', 'Kubernetes'],
      projects: [
        { name: 'Ledger', summary: 'Cut settlement time from 2 days to 4 hours.', url: '' },
      ],
      locations: ['Bengaluru', 'Remote'],
      country: 'IN',
      extraFacts: [{ question: 'Notice period?', answer: '30 days' }],
    });
    expect(result.data.targets).toEqual({
      roles: ['backend engineer', 'platform engineer'],
      minSalary: 2_500_000,
      salaryCurrency: 'INR',
      cityIds: [1277333],
      distanceKm: 30,
      remote: 'any',
      avoidCompanies: ['Globex', 'Initech'],
    });
    expect(result.data.sampleEmails).toEqual(['Hello, I read your post about ledgers.']);
    // And back again for the form.
    const values = profileToFormValues(result.data);
    expect(values.skills).toBe('Go, PostgreSQL, Kubernetes');
    expect(values.sampleEmails).toHaveLength(3);
    expect(validateProfileForm(values).ok).toBe(true);
  });

  it('reports errors by field', () => {
    const broken = valid
      .filter(([key]) => key !== 'fullName' && key !== 'yearsOfExperience')
      .map(([key, value]): [string, string] =>
        key === 'email' ? [key, 'not-an-email'] : [key, value],
      );
    broken.push(
      ['yearsOfExperience', 'four'],
      ['project_name', 'No summary'],
      ['project_summary', ''],
      ['project_url', ''],
    );
    const result = validateProfileForm(readProfileForm(form(broken)));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors['profile.fullName']).toBe('Enter your full name.');
    expect(result.errors['profile.email']).toBe('Enter a valid email address.');
    expect(result.errors['profile.yearsOfExperience']).toMatch(/years of experience/);
    expect(
      Object.keys(result.errors).some((key) => /^profile\.projects\.\d+\.summary$/.test(key)),
    ).toBe(true);
  });

  it('accepts only real PDFs up to 5 MB as a resume', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7');
    expect(checkResume({ type: 'application/pdf', size: 1000 }, pdf)).toBeNull();
    expect(checkResume({ type: 'application/pdf', size: RESUME_MAX_BYTES }, pdf)).toBeNull();
    expect(checkResume({ type: 'application/pdf', size: RESUME_MAX_BYTES + 1 }, pdf)).toMatch(
      /5 MB/,
    );
    expect(checkResume({ type: 'image/png', size: 1000 }, pdf)).toMatch(/PDF/);
    expect(
      checkResume({ type: 'application/pdf', size: 1000 }, new TextEncoder().encode('<html>')),
    ).toMatch(/does not look like a PDF/);
  });
});

describe('small helpers', () => {
  it('parses the timestamps Postgres hands back as text', () => {
    expect(toDate('2026-11-30 19:38:05.125429+00')?.toISOString()).toBe('2026-11-30T19:38:05.125Z');
    expect(toDate('2026-11-30 19:38:05+05:30')?.toISOString()).toBe('2026-11-30T14:08:05.000Z');
    expect(toDate('2026-11-30 19:38:05.5-08')?.toISOString()).toBe('2026-12-01T03:38:05.500Z');
    expect(toDate('2026-11-30')?.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    const date = new Date('2026-01-01T00:00:00Z');
    expect(toDate(date)).toBe(date);
    expect(toDate(null)).toBeNull();
    expect(toDate('not a date')).toBeNull();
  });

  it('raises the alarm when more than a tenth of open jobs vanish in a day', () => {
    expect(openJobsDrop(900, 1000)).toEqual({ fraction: 0.1, alarm: false });
    expect(openJobsDrop(899, 1000).alarm).toBe(true);
    expect(openJobsDrop(1100, 1000)).toEqual({ fraction: 0, alarm: false });
    expect(openJobsDrop(0, 0)).toEqual({ fraction: 0, alarm: false });
    expect(openJobsDrop(0, 50)).toEqual({ fraction: 1, alarm: true });
  });

  it('reads the site address and contact email from the environment', () => {
    expect(siteUrl({})).toBe('http://localhost:3000');
    expect(siteUrl({ SITE_URL: 'https://jobs.example/' })).toBe('https://jobs.example');
    expect(siteUrl({ SITE_URL: 'javascript:alert(1)' })).toBe('http://localhost:3000');
    expect(contactEmail({})).toBeNull();
    expect(contactEmail({ CONTACT_EMAIL: ' hello@jobs.example ' })).toBe('hello@jobs.example');
    expect(contactEmail({ CONTACT_EMAIL: '"><script>' })).toBeNull();
  });
});
