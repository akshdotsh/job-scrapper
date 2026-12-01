// Shared test scaffolding: fixtures, a fake ClaudeClient, and rows in a test database.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  applications,
  companies,
  jobs,
  profile,
  sources,
  type Application,
  type Db,
} from '@branchroles/db';
import type { ClaudeClient, StructuredRequest } from '../../src/claude-types';
import { profileDataSchema, type ProfileData } from '../../src/profile';
import {
  createFakeFormPage,
  createFakeOpener,
  type FakePageOptions,
} from '../../src/apply/testing';
import type { ApplyDeps } from '../../src/apply/types';

export const URLS = {
  greenhouse: 'https://job-boards.greenhouse.io/acmepayments/jobs/4000001',
  lever: 'https://jobs.lever.co/acmepayments/11111111-2222-3333-4444-555555555555',
  ashby: 'https://jobs.ashbyhq.com/acmepayments/99999999-aaaa-bbbb-cccc-dddddddddddd',
  workable: 'https://apply.workable.com/acmepayments/j/ABCDEF1234/',
  unsupported: 'https://careers.acmepayments.example/jobs/42',
} as const;

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

/** The fixture with extra markup placed just above its submit button. */
export function withExtra(html: string, extra: string): string {
  if (!html.includes('<!--EXTRA-->')) throw new Error('fixture has no <!--EXTRA--> marker');
  return html.replace('<!--EXTRA-->', extra);
}

export const CONFIRMATION_HTML =
  '<html><body><main><h1>Thank you for applying.</h1><p>Your application has been received.</p></main></body></html>';

export const SNIPPETS = {
  recaptcha:
    '<div class="g-recaptcha" data-sitekey="test-site-key"></div><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?k=test"></iframe>',
  hcaptcha: '<div id="h-captcha" class="h-captcha" data-size="invisible"></div>',
  turnstile:
    '<iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/"></iframe>',
  humanText: '<p>Please verify you are human to continue.</p>',
  password:
    '<label for="pw">Password</label><input id="pw" name="password" type="password" required />',
  signInText: '<p>Sign in to apply for this position.</p>',
  certifyCheckbox:
    '<label><input type="checkbox" name="certify" required /> I certify that the information in this application is true and complete.</label>',
  penaltyText:
    '<p>By submitting, I declare under penalty of perjury that the foregoing is accurate.</p>',
  backgroundCheck:
    '<label><input type="checkbox" name="bg" required /> I consent to a background check being run on me.</label>',
  signature:
    '<label for="sig">Electronic signature: type your full name</label><input id="sig" name="signature" type="text" required />',
  privacy:
    '<label><input type="checkbox" name="privacy_ack" required /> I agree to the Privacy Policy.</label>',
} as const;

export const BASE_PROFILE: ProfileData = profileDataSchema.parse({
  profile: {
    fullName: 'Asha Verma',
    email: 'asha.verma@example.com',
    phone: '+91 98765 43210',
    headline: 'Backend engineer',
    yearsOfExperience: 6,
    skills: ['TypeScript', 'Go', 'PostgreSQL'],
    projects: [
      {
        name: 'Ledger service',
        summary:
          'Rebuilt the payments ledger and cut reconciliation time from 4 hours to 12 minutes.',
      },
    ],
    links: {
      linkedin: 'https://www.linkedin.com/in/asha-verma-example',
      github: 'https://github.com/asha-verma-example',
      portfolio: 'https://asha-verma.example.com',
    },
    noticePeriod: '30 days',
    currentSalary: 'INR 38 LPA',
    expectedSalary: 'INR 48 LPA',
    workAuthorisation: 'Indian citizen, authorised to work in India',
    locations: ['Remote', 'Bengaluru'],
    country: 'IN',
    extraFacts: [
      { question: 'Are you legally authorized to work in India?', answer: 'Yes' },
      {
        question: 'Will you now or in the future require visa sponsorship to work in India?',
        answer: 'No',
      },
      { question: 'Current company', answer: 'Examplesoft' },
    ],
  },
  targets: {},
  sampleEmails: [],
});

export function profileWith(changes: Partial<ProfileData['profile']>): ProfileData {
  return { ...BASE_PROFILE, profile: { ...BASE_PROFILE.profile, ...changes } };
}

export interface RecordedRequest {
  tier: string;
  system: string;
  cachedContext: string[];
  user: string;
  question: string;
}
export interface FakeClaude extends ClaudeClient {
  requests: RecordedRequest[];
}

type Reply = { answer: string | null; needsHuman: boolean; basis: string };
const NEEDS_HUMAN: Reply = { answer: null, needsHuman: true, basis: '' };

/** What a careful model would say for the fixture questions, given BASE_PROFILE. */
export function profileOnlyReply(question: string): Reply {
  if (/programming languages/i.test(question)) {
    return { answer: 'TypeScript and Go, on PostgreSQL.', needsHuman: false, basis: 'skills' };
  }
  if (/project you are proud of|something you built/i.test(question)) {
    return {
      answer:
        'I rebuilt the payments ledger and cut reconciliation time from 4 hours to 12 minutes.',
      needsHuman: false,
      basis: 'projects: Ledger service',
    };
  }
  if (/Bengaluru office/i.test(question)) {
    return { answer: 'Yes', needsHuman: false, basis: 'locations: Bengaluru' };
  }
  if (/PostgreSQL/i.test(question)) {
    return { answer: 'Yes', needsHuman: false, basis: 'skills: PostgreSQL' };
  }
  return NEEDS_HUMAN;
}

/** A ClaudeClient that answers from a function and validates its output against the schema. */
export function fakeClaude(reply: (question: string) => unknown = profileOnlyReply): FakeClaude {
  const requests: RecordedRequest[] = [];
  return {
    requests,
    async structured<T>(request: StructuredRequest<T>): Promise<T> {
      const question = /^Question: (.*)$/m.exec(request.user)?.[1] ?? '';
      requests.push({
        tier: request.tier,
        system: request.system,
        cachedContext: request.cachedContext ?? [],
        user: request.user,
        question,
      });
      return request.schema.parse(reply(question));
    },
  };
}

export interface Scratch {
  dir: string;
  resumePath: string;
  cleanup(): void;
}

/** A temp directory holding a stand-in resume file and the screenshots of a test file. */
export function createScratch(): Scratch {
  const dir = mkdtempSync(join(tmpdir(), 'apply-test-'));
  const resumePath = join(dir, 'resume.pdf');
  writeFileSync(resumePath, '%PDF-1.4 test resume');
  return { dir, resumePath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function saveProfile(db: Db, data: ProfileData, resumePath: string): Promise<void> {
  await db
    .insert(profile)
    .values({ id: 1, data, resumePath })
    .onConflictDoUpdate({ target: profile.id, set: { data, resumePath } });
}

let counter = 0;

/** A company, source, job and application row; returns the application id. */
export async function addApplication(
  db: Db,
  applyUrl: string,
  overrides: Partial<typeof applications.$inferInsert> = {},
): Promise<number> {
  counter += 1;
  const tag = `${Date.now().toString(36)}-${counter}`;
  const [company] = await db
    .insert(companies)
    .values({ name: 'Acme Payments', slug: `acme-${tag}` })
    .returning({ id: companies.id });
  const [source] = await db
    .insert(sources)
    .values({ companyId: company?.id, kind: 'ats', provider: 'test', slug: `acme-${tag}` })
    .returning({ id: sources.id });
  if (!company || !source) throw new Error('seed failed');
  const [job] = await db
    .insert(jobs)
    .values({
      publicId: `job-${tag}`,
      companyId: company.id,
      sourceId: source.id,
      sourceJobId: tag,
      title: 'Senior Backend Engineer',
      descriptionHtml: '<p>Build the ledger.</p>',
      descriptionText: 'Build the ledger.',
      applyUrl,
      contentHash: tag,
      dedupeKey: tag,
    })
    .returning({ id: jobs.id });
  if (!job) throw new Error('seed failed');
  const [application] = await db
    .insert(applications)
    .values({ jobId: job.id, score: 80, ...overrides })
    .returning({ id: applications.id });
  if (!application) throw new Error('seed failed');
  return application.id;
}

export async function getApplication(db: Db, id: number): Promise<Application> {
  const [row] = await db.select().from(applications).where(eq(applications.id, id));
  if (!row) throw new Error(`application ${id} not found`);
  return row;
}

/** ApplyDeps over fake pages, with the waits shortened so tests do not sleep. */
export function fakeDeps(
  claude: ClaudeClient,
  dataDir: string,
  pageOptions: (url: string) => Omit<FakePageOptions, 'url'>,
  options: { headful?: boolean } = {},
) {
  const opener = createFakeOpener(
    (url) => createFakeFormPage({ url, ...pageOptions(url) }),
    options,
  );
  const deps: ApplyDeps = {
    claude,
    open: opener.open,
    dataDir,
    confirmationTimeoutMs: 40,
    confirmationPollMs: 5,
    pauseMs: 0,
  };
  return { deps, opener };
}
