import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contacts, suppression } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  createHunterVerifier,
  emailPatterns,
  extractHiringManager,
  findContact,
  recruitingEmailsInPage,
  type EmailVerifier,
} from '../src/index';
import { fakePages, resetDb, seedCompany, seedContact, seedJob } from './helpers';

function fakeVerifier(verdicts: Record<string, 'valid' | 'invalid' | 'unknown'>) {
  const asked: string[] = [];
  const verifier: EmailVerifier = {
    async verify(email) {
      asked.push(email);
      return verdicts[email] ?? 'unknown';
    },
  };
  return { verifier, asked };
}

describe('extractHiringManager', () => {
  it.each([
    ['Hiring manager: Jane Doe\nLocation: Pune', { name: 'Jane Doe', role: null }],
    [
      'The hiring manager is Ravi Menon and the team is five people.',
      { name: 'Ravi Menon', role: null },
    ],
    ['You will report to Jane Doe, VP Engineering.', { name: 'Jane Doe', role: 'VP Engineering' }],
    [
      "Reporting to our CTO, Mary-Ann O'Neil, you will own the API.",
      { name: "Mary-Ann O'Neil", role: 'CTO' },
    ],
    ['Hiring Manager: Jane Doe Senior Director of Data', { name: 'Jane Doe', role: null }],
  ])('%s', (text, expected) => {
    expect(extractHiringManager(text)).toEqual(expected);
  });

  it.each([
    'You will report to the Head of Engineering.',
    'Reports to Head Of Engineering, Platform.',
    'Hiring manager: Engineering Director',
    'You will report to engineering leadership, and work with Jane.',
    'We are hiring. Manager experience is a plus.',
    'Hiring manager: Jane',
  ])('finds no name in: %s', (text) => {
    expect(extractHiringManager(text)).toBeNull();
  });
});

describe('recruitingEmailsInPage', () => {
  it('keeps recruiting mailboxes on the company domain, best first', () => {
    const html = `
      <a href="mailto:hr@acme.test?subject=Hello">HR</a>
      <a href="mailto:Careers@Acme.test">Careers</a>
      <a href="mailto:press@acme.test">Press</a>
      <a href="mailto:jobs@other.test">Elsewhere</a>
      <p>Or write to talent@eu.acme.test, or to jane.doe@acme.test.</p>
      <script>var x = "jobs@acme.test";</script>`;
    expect(recruitingEmailsInPage(html, 'acme.test')).toEqual([
      'careers@acme.test',
      'hr@acme.test',
      'talent@eu.acme.test',
    ]);
  });
});

describe('emailPatterns', () => {
  it('builds first@, first.last@ and flast@', () => {
    expect(emailPatterns('Jane Doe', 'acme.test')).toEqual([
      'jane@acme.test',
      'jane.doe@acme.test',
      'jdoe@acme.test',
    ]);
    expect(emailPatterns("Zoë Mary O'Neil", 'acme.test')).toEqual([
      'zoe@acme.test',
      'zoe.oneil@acme.test',
      'zoneil@acme.test',
    ]);
    expect(emailPatterns('Jane', 'acme.test')).toEqual([]);
  });
});

describe('createHunterVerifier', () => {
  const answer = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('is undefined without a key, which skips the pattern step', () => {
    expect(createHunterVerifier({})).toBeUndefined();
    expect(createHunterVerifier({ HUNTER_API_KEY: '  ' })).toBeUndefined();
  });

  it('sends the key in a header and maps the statuses', async () => {
    const seen: { url: string; key: string | null }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), key: new Headers(init?.headers).get('x-api-key') });
      return new Response(JSON.stringify({ data: { status: 'valid', score: 96 } }), {
        status: 200,
      });
    };
    const verifier = createHunterVerifier({ HUNTER_API_KEY: 'test-key' }, fetchImpl);
    expect(await verifier?.verify('jane.doe@acme.test')).toBe('valid');
    expect(seen).toEqual([
      {
        url: 'https://api.hunter.io/v2/email-verifier?email=jane.doe%40acme.test',
        key: 'test-key',
      },
    ]);
    expect(seen[0]?.url).not.toContain('test-key');

    const verdict = (status: number, body: unknown) =>
      createHunterVerifier({ HUNTER_API_KEY: 'k' }, answer(status, body))?.verify('a@acme.test');
    expect(await verdict(200, { data: { status: 'invalid' } })).toBe('invalid');
    // A catch-all domain proves nothing about one mailbox.
    expect(await verdict(200, { data: { status: 'accept_all' } })).toBe('unknown');
    expect(await verdict(202, { data: { status: 'valid' } })).toBe('unknown');
    expect(await verdict(429, { errors: [] })).toBe('unknown');
    expect(await verdict(200, { unexpected: true })).toBe('unknown');
  });
});

describe('findContact', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.destroy();
  });
  beforeEach(async () => {
    await resetDb(t);
  });

  const allContacts = () => t.db.select().from(contacts);

  it('step 1: uses an email the employer published in a posting, and treats it as verified', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme, { descriptionText: 'Send your CV to jobs@acme.test.' });
    await seedContact(t, acme, { email: 'other@acme.test', source: 'posting', verified: false });
    await seedContact(t, acme, { email: 'jobs@acme.test', source: 'posting', verified: false });
    const pages = fakePages();

    const found = await findContact(t.db, { pages }, job);
    expect(found).toMatchObject({ email: 'jobs@acme.test', source: 'posting', verified: true });
    expect(pages.calls).toEqual([]);
    const stored = (await allContacts()).find((c) => c.email === 'jobs@acme.test');
    expect(stored?.verified).toBe(true);
  });

  it('step 3: takes a recruiting address from the company pages and stops at the first page with one', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme);
    const pages = fakePages({
      'https://acme.test/contact':
        '<a href="mailto:talent@acme.test">Talent</a> <a href="mailto:sales@acme.test">Sales</a>',
      'https://acme.test/team': '<a href="mailto:careers@acme.test">Careers</a>',
    });

    const found = await findContact(t.db, { pages }, job);
    expect(found).toMatchObject({
      email: 'talent@acme.test',
      source: 'company_page',
      verified: true,
    });
    expect(pages.calls).toEqual(['https://acme.test/careers', 'https://acme.test/contact']);
    expect((await allContacts()).map((c) => c.email)).toEqual(['talent@acme.test']);

    // The next job at the company reuses the stored contact without fetching again.
    const second = await findContact(t.db, { pages }, await seedJob(t, acme));
    expect(second?.email).toBe('talent@acme.test');
    expect(pages.calls).toHaveLength(2);
  });

  it('step 3: fetches at most four pages, only on the company site, and never invents an address', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme);
    const pages = fakePages({
      'https://acme.test/about': '<p>We build ledgers. Follow us on LinkedIn.</p>',
    });

    expect(await findContact(t.db, { pages }, job)).toBeNull();
    expect(pages.calls).toEqual([
      'https://acme.test/careers',
      'https://acme.test/contact',
      'https://acme.test/team',
      'https://acme.test/about',
    ]);
    expect(await allContacts()).toEqual([]);
  });

  it('steps 2 and 4: a named hiring manager plus a verified pattern', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme, {
      descriptionText: 'You will report to Jane Doe, VP Engineering.',
    });
    const { verifier, asked } = fakeVerifier({ 'jane.doe@acme.test': 'valid' });

    const found = await findContact(t.db, { pages: fakePages(), verifier }, job);
    expect(found).toMatchObject({
      email: 'jane.doe@acme.test',
      name: 'Jane Doe',
      role: 'VP Engineering',
      source: 'pattern_verified',
      verified: true,
    });
    // It stopped at the first valid address.
    expect(asked).toEqual(['jane@acme.test', 'jane.doe@acme.test']);
    expect(await allContacts()).toHaveLength(1);
  });

  it('step 4: an unverified guess is never stored or returned', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme, { descriptionText: 'Hiring manager: Jane Doe' });

    const unsure = fakeVerifier({ 'jane@acme.test': 'unknown', 'jane.doe@acme.test': 'invalid' });
    expect(
      await findContact(t.db, { pages: fakePages(), verifier: unsure.verifier }, job),
    ).toBeNull();
    expect(unsure.asked).toHaveLength(3);

    // Without a verifier the step is skipped entirely.
    expect(await findContact(t.db, { pages: fakePages() }, job)).toBeNull();

    // A verifier that fails is the same as "unknown".
    const broken: EmailVerifier = {
      async verify() {
        throw new Error('verifier down');
      },
    };
    expect(await findContact(t.db, { pages: fakePages(), verifier: broken }, job)).toBeNull();
    expect(await allContacts()).toEqual([]);
  });

  it('step 5: a contact the owner pasted wins, before any network work', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme, {
      descriptionText: 'Hiring manager: Jane Doe. Or write to jobs@acme.test.',
    });
    await seedContact(t, acme, { email: 'jobs@acme.test', source: 'posting' });
    await seedContact(t, acme, {
      email: 'founder@acme.test',
      source: 'manual',
      verified: false,
      name: 'Sam Lee',
    });
    const pages = fakePages({
      'https://acme.test/careers': '<a href="mailto:careers@acme.test">x</a>',
    });
    const { verifier, asked } = fakeVerifier({ 'jane@acme.test': 'valid' });

    const found = await findContact(t.db, { pages, verifier }, job);
    expect(found).toMatchObject({ email: 'founder@acme.test', source: 'manual', verified: true });
    expect(pages.calls).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('follows the ladder order: posting, then company pages, then pattern', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme, { descriptionText: 'Hiring manager: Jane Doe' });
    const pages = fakePages({
      'https://acme.test/careers': '<a href="mailto:careers@acme.test">x</a>',
    });
    const { verifier, asked } = fakeVerifier({ 'jane@acme.test': 'valid' });

    const found = await findContact(t.db, { pages, verifier }, job);
    expect(found?.source).toBe('company_page');
    expect(asked).toEqual([]);
  });

  it('never returns a suppressed address and moves down the ladder instead', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const job = await seedJob(t, acme);
    await seedContact(t, acme, { email: 'Jobs@acme.test', source: 'posting' });
    await t.db.insert(suppression).values([
      { email: 'jobs@acme.test', reason: 'bounced' },
      { email: 'careers@acme.test', reason: 'asked_to_stop' },
    ]);
    const pages = fakePages({
      'https://acme.test/careers':
        '<a href="mailto:careers@acme.test">x</a> <a href="mailto:hr@acme.test">y</a>',
    });

    const found = await findContact(t.db, { pages }, job);
    expect(found?.email).toBe('hr@acme.test');
    expect((await allContacts()).map((c) => c.email).sort()).toEqual([
      'Jobs@acme.test',
      'hr@acme.test',
    ]);
  });

  it('returns null for a company with no website or domain, without fetching', async () => {
    const nowhere = await seedCompany(t, { domain: null, website: null });
    const pages = fakePages();
    expect(await findContact(t.db, { pages }, await seedJob(t, nowhere))).toBeNull();
    expect(pages.calls).toEqual([]);
  });

  it('gives up on the company pages when the fetcher stops (403 or 429)', async () => {
    const acme = await seedCompany(t, { slug: 'acme' });
    const calls: string[] = [];
    const pages = {
      async get(url: string): Promise<{ status: number; text: string }> {
        calls.push(url);
        throw new Error('CrawlStopError: 429');
      },
    };
    expect(await findContact(t.db, { pages }, await seedJob(t, acme))).toBeNull();
    expect(calls).toHaveLength(1);
  });
});
