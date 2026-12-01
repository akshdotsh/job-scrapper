import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applications } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  autoSendMinScore,
  checkSchema,
  countWords,
  draftProblems,
  draftSchema,
  fakeClaudeClient,
  fakeMail,
  MAX_BODY_WORDS,
  NO_CONTACT_QUESTION,
  OPT_OUT_LINE,
  researchSchema,
  runDrafting,
  type EmailDraft,
  type StructuredRequest,
} from '../src/index';
import {
  fakePages,
  goodBody,
  OWNER,
  quiet,
  resetDb,
  seedApplication,
  seedCompany,
  seedContact,
  seedJob,
  seedProfile,
} from './helpers';

type Check = {
  claimsTraceable: boolean;
  specificHook: boolean;
  oneClearAsk: boolean;
  noFlatteryFiller: boolean;
  reasons: string[];
};
const PASS: Check = {
  claimsTraceable: true,
  specificHook: true,
  oneClearAsk: true,
  noFlatteryFiller: true,
  reasons: [],
};
const FAIL: Check = {
  claimsTraceable: false,
  specificHook: true,
  oneClearAsk: true,
  noFlatteryFiller: true,
  reasons: ['"led a team of 12" is not in the profile.'],
};
const draft = (body = goodBody()): EmailDraft => ({
  subject: 'Backend Engineer at Acme',
  body,
  factsUsed: ['Cut nightly sync time from 4 hours to 20 minutes.'],
});

/** A fake that answers each kind of call from a queue; the last entry repeats. */
function scripted(script: { drafts?: EmailDraft[]; checks?: Check[] }) {
  const drafts = [...(script.drafts ?? [draft()])];
  const checks = [...(script.checks ?? [PASS])];
  const take = <T>(queue: T[]): T => (queue.length > 1 ? (queue.shift() as T) : (queue[0] as T));
  const claude = fakeClaudeClient((req) => {
    if (req.schema === researchSchema)
      return { facts: ['Acme rewrote its sync service in 2025.', 'b', 'c', 'd'] };
    if (req.schema === draftSchema) return take(drafts);
    if (req.schema === checkSchema) return take(checks);
    throw new Error('unexpected call');
  });
  const of = (schema: unknown): StructuredRequest<unknown>[] =>
    claude.calls.filter((c) => c.schema === schema);
  return { claude, of };
}

describe('draftProblems', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
  const close = `\n\n${OPT_OUT_LINE}\n\n${OWNER}`;
  const closeWords = countWords(close);

  it('accepts a short plain-text email with the sign-off', () => {
    expect(draftProblems(draft(), OWNER)).toEqual([]);
  });

  it(`allows ${MAX_BODY_WORDS} words and rejects one more`, () => {
    const atLimit = `${words(MAX_BODY_WORDS - closeWords)}${close}`;
    expect(countWords(atLimit)).toBe(MAX_BODY_WORDS);
    expect(draftProblems(draft(atLimit), OWNER)).toEqual([]);
    const over = `${words(MAX_BODY_WORDS - closeWords + 1)}${close}`;
    expect(draftProblems(draft(over), OWNER).join(' ')).toMatch(/131 words/);
  });

  it.each([
    ['<b>Hello</b>', /HTML/],
    ['**Hello**', /markdown bold/],
    ['# Hello', /markdown headings/],
    ['See [my site](https://asha.test)', /markdown links/],
    ['I use `psql`', /backticks/],
  ])('rejects markup: %s', (markup, expected) => {
    expect(
      draftProblems(
        draft(`${markup}
${goodBody()}`),
        OWNER,
      ).join(' '),
    ).toMatch(expected);
  });

  it('requires the real name on its own line at the end', () => {
    const unsigned = goodBody().replace(`\n${OWNER}`, '\nBest');
    expect(draftProblems(draft(unsigned), OWNER).join(' ')).toMatch(
      /must end with the name "Asha Rao"/,
    );
    const wrongName = goodBody().replace(`\n${OWNER}`, '\nA. Rao');
    expect(draftProblems(draft(wrongName), OWNER)).toHaveLength(1);
    // A link under the name is fine.
    expect(draftProblems(draft(`${goodBody()}\nhttps://asha.test`), OWNER)).toEqual([]);
  });

  it('requires a line offering not to be followed up', () => {
    const without = goodBody().replace(OPT_OUT_LINE, 'Thanks for reading.');
    expect(draftProblems(draft(without), OWNER).join(' ')).toMatch(/ask not to be followed up/);
    const own = goodBody().replace(
      OPT_OUT_LINE,
      'If this is not for you, tell me and I will not follow up.',
    );
    expect(draftProblems(draft(own), OWNER)).toEqual([]);
  });

  it('requires a one-line subject', () => {
    expect(draftProblems({ subject: ' ', body: goodBody() }, OWNER)).toHaveLength(1);
    expect(draftProblems({ subject: 'a\nb', body: goodBody() }, OWNER)).toHaveLength(1);
  });
});

describe('autoSendMinScore', () => {
  it('is off unless the variable holds a number', () => {
    expect(autoSendMinScore({})).toBeNull();
    expect(autoSendMinScore({ AUTO_SEND_MIN_SCORE: '' })).toBeNull();
    expect(autoSendMinScore({ AUTO_SEND_MIN_SCORE: 'yes' })).toBeNull();
    expect(autoSendMinScore({ AUTO_SEND_MIN_SCORE: '-1' })).toBeNull();
    expect(autoSendMinScore({ AUTO_SEND_MIN_SCORE: ' 90 ' })).toBe(90);
  });
});

describe('runDrafting', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.destroy();
  });
  beforeEach(async () => {
    await resetDb(t);
    await seedProfile(t);
  });

  const load = async (id: number) => {
    const [row] = await t.db.select().from(applications).where(eq(applications.id, id));
    if (!row) throw new Error('application missing');
    return row;
  };

  /** One queued application at a company with a pasted contact. */
  async function queued(score = 80) {
    const company = await seedCompany(t, {
      slug: `acme-${score}-${Math.random().toString(36).slice(2, 8)}`,
    });
    const job = await seedJob(t, company);
    const contact = await seedContact(t, company, {
      email: `sam@${company.slug}.test`,
      name: 'Sam Lee',
      role: 'CTO',
    });
    const application = await seedApplication(t, job, { score });
    return { company, job, contact, application };
  }

  it('researches, drafts, checks, saves the email and creates a Gmail draft', async () => {
    const { company, contact, application } = await queued();
    const { claude, of } = scripted({});
    const mail = fakeMail();
    const pages = fakePages({
      [`https://${company.slug}.test/about`]: '<main>Acme rewrote its sync service in 2025.</main>',
    });

    const summary = await runDrafting(t.db, { claude, pages, mail }, { env: {}, log: quiet });
    expect(summary).toEqual({
      considered: 1,
      drafted: 1,
      noContact: 0,
      needsInput: 0,
      autoApproved: 0,
      failed: 0,
    });

    const saved = await load(application.id);
    expect(saved).toMatchObject({
      status: 'queued',
      emailApproved: false,
      contactId: contact.id,
      emailSubject: 'Backend Engineer at Acme',
      emailBody: goodBody(),
      factsUsed: ['Cut nightly sync time from 4 hours to 20 minutes.'],
      needsInputQuestion: null,
    });
    expect(saved.gmailDraftId).toBe('draft-1');
    expect(mail.drafts.get('draft-1')).toMatchObject({
      to: contact.email,
      subject: 'Backend Engineer at Acme',
    });
    // Drafting never sends.
    expect(mail.sent).toEqual([]);

    // The three calls of the guide's table, on the right tiers.
    expect(claude.calls.map((c) => c.tier)).toEqual(['fast', 'draft', 'fast']);
    expect(of(researchSchema)[0]?.user).toContain('Acme rewrote its sync service in 2025.');
    const draftCall = of(draftSchema)[0];
    // Profile and sample emails repeat in every call, so they sit in the cached context.
    expect(draftCall?.cachedContext?.[0]).toContain('Ledger sync');
    expect(draftCall?.cachedContext?.[1]).toContain('Hi Sam, I saw the post');
    expect(draftCall?.user).not.toContain('Ledger sync');
    // At most three research facts are passed on.
    expect(draftCall?.user).toContain('- c');
    expect(draftCall?.user).not.toContain('- d');
    expect(draftCall?.user).toContain('Sam Lee, CTO');
    expect(of(checkSchema)[0]?.cachedContext?.[0]).toContain('Ledger sync');
    // The contact's address is never sent to the model.
    for (const call of claude.calls) {
      expect(`${call.system}${call.user}${call.cachedContext?.join('')}`).not.toContain(
        contact.email,
      );
    }

    // A drafted application waits for approval and is not drafted again.
    const again = await runDrafting(t.db, { claude, pages, mail }, { env: {}, log: quiet });
    expect(again.considered).toBe(0);
    expect(claude.calls).toHaveLength(3);
  });

  it('redrafts once with the reasons when the check fails, and accepts a second draft that passes', async () => {
    const { application } = await queued();
    const { claude, of } = scripted({ checks: [FAIL, PASS] });

    const summary = await runDrafting(
      t.db,
      { claude, pages: fakePages() },
      { env: {}, log: quiet },
    );
    expect(summary).toMatchObject({ drafted: 1, needsInput: 0 });
    expect(of(draftSchema)).toHaveLength(2);
    expect(of(draftSchema)[1]?.user).toContain('"led a team of 12" is not in the profile.');
    expect((await load(application.id)).status).toBe('queued');
  });

  it('sets needs_input with the reasons after a second failed check', async () => {
    const { application } = await queued();
    const { claude, of } = scripted({ checks: [FAIL] });
    const mail = fakeMail();

    const summary = await runDrafting(
      t.db,
      { claude, pages: fakePages(), mail },
      { env: { AUTO_SEND_MIN_SCORE: '0' }, log: quiet },
    );
    expect(summary).toMatchObject({ drafted: 0, needsInput: 1, autoApproved: 0 });
    expect(of(draftSchema)).toHaveLength(2);
    expect(of(checkSchema)).toHaveLength(2);

    const saved = await load(application.id);
    expect(saved.status).toBe('needs_input');
    expect(saved.emailApproved).toBe(false);
    expect(saved.needsInputQuestion).toContain('"led a team of 12" is not in the profile.');
    expect(saved.gmailDraftId).toBeNull();
    expect(mail.drafts.size).toBe(0);
  });

  it('rejects in code a draft over 130 words or without the sign-off, whatever the model check would say', async () => {
    const { application } = await queued();
    const long = goodBody(Array.from({ length: 130 }, () => 'really').join(' '));
    const { claude, of } = scripted({ drafts: [draft(long), draft()] });

    await runDrafting(t.db, { claude, pages: fakePages() }, { env: {}, log: quiet });
    // The broken draft never reached the model check; the redraft was told why.
    expect(of(checkSchema)).toHaveLength(1);
    expect(of(draftSchema)[1]?.user).toMatch(/the limit is 130/);
    expect((await load(application.id)).emailBody).toBe(goodBody());

    await resetDb(t);
    await seedProfile(t);
    const second = await queued();
    const unsigned = goodBody().replace(OWNER, 'Cheers').replace(OPT_OUT_LINE, '');
    const stubborn = scripted({ drafts: [draft(unsigned)] });
    const summary = await runDrafting(
      t.db,
      { claude: stubborn.claude, pages: fakePages() },
      { env: {}, log: quiet },
    );
    expect(summary).toMatchObject({ drafted: 0, needsInput: 1 });
    expect(stubborn.of(checkSchema)).toHaveLength(0);
    const saved = await load(second.application.id);
    expect(saved.status).toBe('needs_input');
    expect(saved.needsInputQuestion).toMatch(/must end with the name "Asha Rao"/);
    expect(saved.needsInputQuestion).toMatch(/ask not to be followed up/);
  });

  it('never auto-approves while AUTO_SEND_MIN_SCORE is unset', async () => {
    const { application } = await queued(100);
    const { claude } = scripted({});
    const summary = await runDrafting(
      t.db,
      { claude, pages: fakePages(), mail: fakeMail() },
      { env: {}, log: quiet },
    );
    expect(summary.autoApproved).toBe(0);
    expect(await load(application.id)).toMatchObject({ status: 'queued', emailApproved: false });
  });

  it('auto-approves at or above AUTO_SEND_MIN_SCORE when it is set, and only then', async () => {
    const high = await queued(90);
    const exact = await queued(85);
    const low = await queued(84);
    const { claude } = scripted({});
    const mail = fakeMail();

    const summary = await runDrafting(
      t.db,
      { claude, pages: fakePages(), mail },
      { env: { AUTO_SEND_MIN_SCORE: '85' }, log: quiet },
    );
    expect(summary).toMatchObject({ drafted: 3, autoApproved: 2 });
    expect(await load(high.application.id)).toMatchObject({
      status: 'approved',
      emailApproved: true,
    });
    expect(await load(exact.application.id)).toMatchObject({
      status: 'approved',
      emailApproved: true,
    });
    expect(await load(low.application.id)).toMatchObject({
      status: 'queued',
      emailApproved: false,
    });
    // Approval is not sending: that is `worker send`, under the sending rules.
    expect(mail.sent).toEqual([]);
  });

  it('leaves an application with no contact queued, with a note, and picks up a pasted contact later', async () => {
    const company = await seedCompany(t, { slug: 'nocontact' });
    const job = await seedJob(t, company);
    const application = await seedApplication(t, job);
    const { claude } = scripted({});
    const pages = fakePages();

    const first = await runDrafting(t.db, { claude, pages }, { env: {}, log: quiet });
    expect(first).toMatchObject({ considered: 1, drafted: 0, noContact: 1 });
    expect(await load(application.id)).toMatchObject({
      status: 'queued',
      needsInputQuestion: NO_CONTACT_QUESTION,
      contactId: null,
      emailBody: null,
    });
    expect(claude.calls).toHaveLength(0);
    expect(pages.calls).toHaveLength(4);

    // The next run does not crawl the company's pages again.
    await runDrafting(t.db, { claude, pages }, { env: {}, log: quiet });
    expect(pages.calls).toHaveLength(4);

    const contact = await seedContact(t, company, { email: 'founder@nocontact.test' });
    const later = await runDrafting(t.db, { claude, pages }, { env: {}, log: quiet });
    expect(later).toMatchObject({ drafted: 1, noContact: 0 });
    expect(await load(application.id)).toMatchObject({
      contactId: contact.id,
      needsInputQuestion: null,
    });
  });

  it('skips an application whose model call fails and carries on with the rest', async () => {
    const broken = await queued(70);
    const fine = await queued(71);
    let first = true;
    const claude = fakeClaudeClient((req) => {
      if (req.schema === researchSchema) {
        if (first) {
          first = false;
          throw new Error('API down');
        }
        return { facts: [] };
      }
      return req.schema === draftSchema ? draft() : PASS;
    });
    const logged: string[] = [];
    const summary = await runDrafting(
      t.db,
      { claude, pages: fakePages() },
      { env: {}, log: (m) => logged.push(m) },
    );
    expect(summary).toMatchObject({ considered: 2, drafted: 1, failed: 1 });
    expect(logged.join('\n')).not.toMatch(/@/);
    // The failed one is still queued and undrafted, so the next run retries it.
    expect(await load(broken.application.id)).toMatchObject({ status: 'queued', emailBody: null });
    expect((await load(fine.application.id)).emailBody).toBe(goodBody());
  });
});
