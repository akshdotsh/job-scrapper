// Shared test data. No real people, companies or addresses: everything uses .test domains.
import { randomBytes } from 'node:crypto';
import {
  applications,
  companies,
  contacts,
  jobs,
  sources,
  type Application,
  type Company,
  type Contact,
  type Job,
  type NewCompany,
  type NewJob,
} from '@branchroles/db';
import type { TestDb } from '@branchroles/db/testing';
import {
  OPT_OUT_LINE,
  profileDataSchema,
  saveProfile,
  type PageFetcher,
  type ProfileData,
} from '../src/index';

export const OWNER = 'Asha Rao';

export const PROFILE: ProfileData = profileDataSchema.parse({
  profile: {
    fullName: OWNER,
    email: 'asha@owner.test',
    yearsOfExperience: 4,
    skills: ['TypeScript', 'PostgreSQL', 'Node.js'],
    projects: [
      { name: 'Ledger sync', summary: 'Cut nightly sync time from 4 hours to 20 minutes.' },
    ],
    locations: ['Bengaluru', 'Remote'],
    country: 'IN',
  },
  targets: {},
  sampleEmails: ['Hi Sam, I saw the post about your queue rewrite. Short version of me: ...'],
});

export async function resetDb(t: TestDb): Promise<void> {
  await t.sql`truncate email_sends, applications, contacts, suppression, job_locations, jobs,
    sources, companies, llm_cache, profile, cities restart identity cascade`;
}

export async function seedProfile(t: TestDb, data: ProfileData = PROFILE): Promise<void> {
  await saveProfile(t.db, data, '/nonexistent/resume.pdf');
}

const unique = () => randomBytes(4).toString('hex');

export async function seedCompany(t: TestDb, values: Partial<NewCompany> = {}): Promise<Company> {
  const slug = values.slug ?? `acme-${unique()}`;
  const [row] = await t.db
    .insert(companies)
    .values({
      name: 'Acme',
      slug,
      domain: `${slug}.test`,
      website: `https://${slug}.test`,
      ...values,
    })
    .returning();
  if (!row) throw new Error('company not inserted');
  return row;
}

export async function seedJob(
  t: TestDb,
  company: Company,
  values: Partial<NewJob> = {},
): Promise<Job> {
  const [source] = await t.db
    .insert(sources)
    .values({ companyId: company.id, kind: 'ats', provider: 'greenhouse', slug: `s-${unique()}` })
    .returning();
  if (!source) throw new Error('source not inserted');
  const id = unique();
  const [row] = await t.db
    .insert(jobs)
    .values({
      publicId: id,
      companyId: company.id,
      sourceId: source.id,
      sourceJobId: id,
      title: 'Backend Engineer',
      descriptionHtml: '<p>Build the sync service.</p>',
      descriptionText: 'Build the sync service. TypeScript and PostgreSQL.',
      applyUrl: `https://jobs.test/${id}`,
      contentHash: `hash-${id}`,
      dedupeKey: `dedupe-${id}`,
      countries: ['IN'],
      ...values,
    })
    .returning();
  if (!row) throw new Error('job not inserted');
  return row;
}

export async function seedContact(
  t: TestDb,
  company: Company,
  values: Partial<Contact> & { email: string },
): Promise<Contact> {
  const [row] = await t.db
    .insert(contacts)
    .values({ companyId: company.id, source: 'manual', verified: true, ...values })
    .returning();
  if (!row) throw new Error('contact not inserted');
  return row;
}

export async function seedApplication(
  t: TestDb,
  job: Job,
  values: Partial<Application> = {},
): Promise<Application> {
  const [row] = await t.db
    .insert(applications)
    .values({ jobId: job.id, score: 80, ...values })
    .returning();
  if (!row) throw new Error('application not inserted');
  return row;
}

/** A company, a job, a verified contact and an approved application with a Gmail draft id. */
export async function seedApproved(
  t: TestDb,
  options: { draftId?: string; email?: string; company?: Company; job?: Partial<NewJob> } = {},
): Promise<{ company: Company; job: Job; contact: Contact; application: Application }> {
  const company = options.company ?? (await seedCompany(t));
  const job = await seedJob(t, company, options.job);
  const contact = await seedContact(t, company, {
    email: options.email ?? `jobs-${unique()}@${company.slug}.test`,
  });
  const application = await seedApplication(t, job, {
    status: 'approved',
    emailApproved: true,
    contactId: contact.id,
    emailSubject: 'Backend Engineer at Acme',
    emailBody: goodBody(),
    gmailDraftId: options.draftId ?? null,
  });
  return { company, job, contact, application };
}

/** A body that passes every code rule. */
export function goodBody(extra = ''): string {
  return [
    'Hi,',
    '',
    `Your sync service rewrite caught my eye. I cut a nightly sync from 4 hours to 20 minutes with TypeScript and PostgreSQL. ${extra}`.trim(),
    '',
    'Could we talk for 15 minutes this week? My resume is attached.',
    '',
    OPT_OUT_LINE,
    '',
    OWNER,
  ].join('\n');
}

export interface FakePages extends PageFetcher {
  calls: string[];
}

/** Pages by URL. Anything else answers 404. */
export function fakePages(pages: Record<string, string> = {}): FakePages {
  const calls: string[] = [];
  return {
    calls,
    async get(url) {
      calls.push(url);
      const text = pages[url];
      return text === undefined ? { status: 404, text: '' } : { status: 200, text };
    },
  };
}

export const quiet = () => undefined;

// Wednesday 11:30 in India (06:00 UTC): inside the sending window for an Indian recipient.
export const WEDNESDAY = new Date('2026-03-04T06:00:00Z');
