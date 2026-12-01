import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applications, emailSends, suppression } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  addWorkingDays,
  dailyCap,
  fakeMail,
  HARD_DAILY_CAP,
  outsideWindow,
  recipientTimeZone,
  runSending,
  sendApprovedDraft,
  SendRefused,
  spacingSeconds,
  type FakeMail,
  type SendRefusalCode,
} from '../src/index';
import {
  quiet,
  resetDb,
  seedApplication,
  seedApproved,
  seedCompany,
  seedContact,
  seedJob,
  seedProfile,
  WEDNESDAY,
} from './helpers';

const minutes = (n: number) => n * 60 * 1000;
const before = (at: Date, ms: number) => new Date(at.getTime() - ms);

describe('sending rules (pure)', () => {
  it('spaces sends 5 to 12 minutes apart, differently per send but the same on a re-check', () => {
    const gaps = Array.from({ length: 300 }, (_, id) => spacingSeconds(id + 1));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(300);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(720);
    expect(new Set(gaps).size).toBeGreaterThan(100);
    expect(spacingSeconds(42)).toBe(spacingSeconds(42));
  });

  it('opens the window on weekdays from 09:30 up to 17:30, in the given zone', () => {
    // India is UTC+05:30, so 04:00 UTC is 09:30 local.
    const ist = (iso: string) => outsideWindow(new Date(iso), 'Asia/Kolkata');
    expect(ist('2026-03-04T03:59:00Z')).toBe('outside_hours');
    expect(ist('2026-03-04T04:00:00Z')).toBeNull();
    expect(ist('2026-03-04T11:59:00Z')).toBeNull();
    expect(ist('2026-03-04T12:00:00Z')).toBe('outside_hours');
    expect(ist('2026-03-07T06:00:00Z')).toBe('weekend');
    expect(ist('2026-03-08T06:00:00Z')).toBe('weekend');
    // Friday 23:00 UTC is already Saturday in India.
    expect(ist('2026-03-06T23:00:00Z')).toBe('weekend');
    // The same instant is the middle of the night in New York.
    expect(outsideWindow(WEDNESDAY, 'America/New_York')).toBe('outside_hours');
  });

  it("derives the recipient's zone from the job's country and falls back to MAIL_DEFAULT_TZ", () => {
    expect(recipientTimeZone(['US'], {})).toBe('America/New_York');
    expect(recipientTimeZone(['de'], {})).toBe('Europe/Berlin');
    expect(recipientTimeZone(['ZZ', 'GB'], {})).toBe('Europe/London');
    expect(recipientTimeZone([], {})).toBe('Asia/Kolkata');
    expect(recipientTimeZone([], { MAIL_DEFAULT_TZ: 'Europe/Paris' })).toBe('Europe/Paris');
    expect(() => recipientTimeZone([], { MAIL_DEFAULT_TZ: 'Mars/Olympus' })).toThrow(
      /MAIL_DEFAULT_TZ/,
    );
  });

  it('counts five working days, skipping the weekend', () => {
    const add = (iso: string) => addWorkingDays(new Date(iso), 5, 'Asia/Kolkata').toISOString();
    expect(add('2026-03-04T06:00:00Z')).toBe('2026-03-11T06:00:00.000Z'); // Wed -> next Wed
    expect(add('2026-03-06T06:00:00Z')).toBe('2026-03-13T06:00:00.000Z'); // Fri -> next Fri
    expect(add('2026-03-02T06:00:00Z')).toBe('2026-03-09T06:00:00.000Z'); // Mon -> next Mon
  });

  it('reads the daily cap from MAIL_DAILY_CAP, defaulting to 15 and never above the hard limit', () => {
    expect(dailyCap({})).toBe(15);
    expect(dailyCap({ MAIL_DAILY_CAP: '20' })).toBe(20);
    expect(dailyCap({ MAIL_DAILY_CAP: '0' })).toBe(0);
    expect(dailyCap({ MAIL_DAILY_CAP: 'lots' })).toBe(15);
    expect(dailyCap({ MAIL_DAILY_CAP: '5000' })).toBe(HARD_DAILY_CAP);
  });
});

describe('sendApprovedDraft', () => {
  let t: TestDb;
  let mail: FakeMail;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.destroy();
  });
  beforeEach(async () => {
    await resetDb(t);
    mail = fakeMail();
  });

  const load = async (id: number) => {
    const [row] = await t.db.select().from(applications).where(eq(applications.id, id));
    if (!row) throw new Error('application missing');
    return row;
  };

  /** An approved application whose Gmail draft exists in the fake mailbox. */
  async function approved(options: Parameters<typeof seedApproved>[1] = {}) {
    const seeded = await seedApproved(t, options);
    const { draftId } = await mail.createDraft({
      to: seeded.contact.email,
      subject: 'Backend Engineer at Acme',
      body: 'Hello',
    });
    await t.db
      .update(applications)
      .set({ gmailDraftId: draftId })
      .where(eq(applications.id, seeded.application.id));
    return { ...seeded, draftId };
  }

  /** Earlier sends, recorded against an unrelated application. */
  async function earlierSends(times: Date[]) {
    const other = await seedCompany(t);
    const application = await seedApplication(t, await seedJob(t, other), { status: 'rejected' });
    if (times.length === 0) return;
    await t.db.insert(emailSends).values(
      times.map((sentAt, i) => ({
        applicationId: application.id,
        toEmail: `past-${i}@elsewhere.test`,
        kind: 'first' as const,
        sentAt,
      })),
    );
  }

  async function expectRefused(
    applicationId: number,
    code: SendRefusalCode,
    now = WEDNESDAY,
    env = {},
  ) {
    const error = await sendApprovedDraft(t.db, mail, applicationId, now, env).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SendRefused);
    expect((error as SendRefused).code).toBe(code);
    // A refusal sends nothing and records nothing.
    expect(mail.sent).toEqual([]);
    return error as SendRefused;
  }

  it('sends an approved draft and records it', async () => {
    const { application, contact, draftId } = await approved();

    const result = await sendApprovedDraft(t.db, mail, application.id, WEDNESDAY, {});
    expect(result).toEqual({
      applicationId: application.id,
      messageId: 'msg-2',
      threadId: 'thread-3',
    });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ draftId, to: contact.email });

    expect(await load(application.id)).toMatchObject({
      status: 'emailed',
      sentAt: WEDNESDAY,
      gmailThreadId: 'thread-3',
    });
    const sends = await t.db.select().from(emailSends);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      applicationId: application.id,
      toEmail: contact.email,
      kind: 'first',
      gmailMessageId: 'msg-2',
      sentAt: WEDNESDAY,
    });
    expect(mail.labels.get('thread-3')).toEqual(['applied']);

    // Sent once: the same application cannot be sent again.
    await sendApprovedDraft(
      t.db,
      mail,
      application.id,
      new Date(WEDNESDAY.getTime() + minutes(30)),
      {},
    ).then(
      () => expect.unreachable(),
      (e: SendRefused) => expect(e.code).toBe('not_approved'),
    );
    expect(mail.sent).toHaveLength(1);
  });

  it('refuses an application that does not exist', async () => {
    await expectRefused(999, 'not_found');
  });

  it('refuses unless email_approved is true and the status is approved', async () => {
    const drafted = await approved();
    await t.db
      .update(applications)
      .set({ emailApproved: false })
      .where(eq(applications.id, drafted.application.id));
    await expectRefused(drafted.application.id, 'not_approved');

    await t.db
      .update(applications)
      .set({ emailApproved: true, status: 'queued' })
      .where(eq(applications.id, drafted.application.id));
    await expectRefused(drafted.application.id, 'not_approved');

    await t.db
      .update(applications)
      .set({ status: 'skipped' })
      .where(eq(applications.id, drafted.application.id));
    await expectRefused(drafted.application.id, 'not_approved');
  });

  it('refuses without a Gmail draft or without a contact', async () => {
    const noDraft = await seedApproved(t);
    await expectRefused(noDraft.application.id, 'no_draft');

    const noContact = await approved();
    await t.db
      .update(applications)
      .set({ contactId: null })
      .where(eq(applications.id, noContact.application.id));
    await expectRefused(noContact.application.id, 'no_contact');
  });

  it('refuses a pattern guess that was never verified', async () => {
    const company = await seedCompany(t);
    const job = await seedJob(t, company);
    const guess = await seedContact(t, company, {
      email: 'jane@guess.test',
      source: 'pattern_verified',
      verified: false,
    });
    const application = await seedApplication(t, job, {
      status: 'approved',
      emailApproved: true,
      contactId: guess.id,
      gmailDraftId: 'draft-x',
    });
    await expectRefused(application.id, 'contact_unverified');
  });

  it('refuses a recipient on the suppression list, whatever the letter case', async () => {
    const { application } = await approved({ email: 'Jobs@Acme.test' });
    await t.db.insert(suppression).values({ email: 'jobs@acme.test', reason: 'asked_to_stop' });
    await expectRefused(application.id, 'suppressed');
    expect((await load(application.id)).status).toBe('approved');
  });

  it.each(['emailed', 'replied', 'interview'] as const)(
    'refuses a second live contact at the same company (other application is %s)',
    async (status) => {
      const first = await approved();
      const otherJob = await seedJob(t, first.company, { title: 'Data Engineer' });
      await seedApplication(t, otherJob, { status });
      await expectRefused(first.application.id, 'company_live_contact');
    },
  );

  it('allows it when the other application at the company is finished, or at another company', async () => {
    const first = await approved();
    await seedApplication(t, await seedJob(t, first.company), { status: 'rejected' });
    await seedApplication(t, await seedJob(t, await seedCompany(t)), { status: 'emailed' });
    await sendApprovedDraft(t.db, mail, first.application.id, WEDNESDAY, {});
    expect(mail.sent).toHaveLength(1);
  });

  it('refuses a recipient who was already emailed for another application', async () => {
    const { application, contact } = await approved();
    const other = await seedApplication(t, await seedJob(t, await seedCompany(t)), {
      status: 'rejected',
    });
    await t.db.insert(emailSends).values({
      applicationId: other.id,
      toEmail: contact.email.toUpperCase(),
      kind: 'first',
      sentAt: new Date('2026-01-05T06:00:00Z'),
    });
    await expectRefused(application.id, 'recipient_already_contacted');
  });

  it('refuses once the daily cap is reached, counted from email_sends', async () => {
    const { application } = await approved();
    // 15 sends in the last 24 hours, the newest 20 minutes ago.
    await earlierSends(
      Array.from({ length: 15 }, (_, i) => before(WEDNESDAY, minutes(20 + i * 30))),
    );
    const refusal = await expectRefused(application.id, 'daily_cap');
    expect(refusal.message).toContain('15');
  });

  it('allows the 15th email of the day, and ignores sends older than 24 hours', async () => {
    const { application } = await approved();
    await earlierSends([
      ...Array.from({ length: 14 }, (_, i) => before(WEDNESDAY, minutes(20 + i * 30))),
      ...Array.from({ length: 10 }, (_, i) => before(WEDNESDAY, minutes(25 * 60 + i))),
    ]);
    await sendApprovedDraft(t.db, mail, application.id, WEDNESDAY, {});
    expect(mail.sent).toHaveLength(1);
  });

  it('takes a lower cap from MAIL_DAILY_CAP', async () => {
    const { application } = await approved();
    await earlierSends([before(WEDNESDAY, minutes(60)), before(WEDNESDAY, minutes(120))]);
    await expectRefused(application.id, 'daily_cap', WEDNESDAY, { MAIL_DAILY_CAP: '2' });
  });

  it('refuses until the spacing interval since the last send has passed', async () => {
    const { application } = await approved();
    const last = before(WEDNESDAY, minutes(4));
    await earlierSends([last]);
    const [row] = await t.db.select().from(emailSends);
    const gap = spacingSeconds(row?.id ?? 0);

    const refusal = await expectRefused(application.id, 'spacing');
    expect(refusal.retryAt).toEqual(new Date(last.getTime() + gap * 1000));
    // One second short of the interval is still refused; the interval itself is enough.
    await expectRefused(application.id, 'spacing', new Date(last.getTime() + (gap - 1) * 1000));
    await sendApprovedDraft(t.db, mail, application.id, new Date(last.getTime() + gap * 1000), {});
    expect(mail.sent).toHaveLength(1);
  });

  it('refuses at the weekend', async () => {
    const { application } = await approved();
    await expectRefused(application.id, 'weekend', new Date('2026-03-07T06:00:00Z'));
  });

  it('refuses outside 09:30 to 17:30', async () => {
    const { application } = await approved();
    await expectRefused(application.id, 'outside_hours', new Date('2026-03-04T03:00:00Z')); // 08:30 IST
    await expectRefused(application.id, 'outside_hours', new Date('2026-03-04T14:00:00Z')); // 19:30 IST
  });

  it("uses the recipient's time zone, not the sender's", async () => {
    // 06:00 UTC is 11:30 in India but 01:00 in New York.
    const american = await approved({ job: { countries: ['US'] } });
    await expectRefused(american.application.id, 'outside_hours', WEDNESDAY);
    // 15:00 UTC is 10:00 in New York (and 20:30 in India).
    await sendApprovedDraft(
      t.db,
      mail,
      american.application.id,
      new Date('2026-03-04T15:00:00Z'),
      {},
    );
    expect(mail.sent).toHaveLength(1);
  });

  it('falls back to MAIL_DEFAULT_TZ when the job has no country', async () => {
    const { application } = await approved({ job: { countries: [] } });
    await expectRefused(application.id, 'outside_hours', WEDNESDAY, {
      MAIL_DEFAULT_TZ: 'America/Los_Angeles',
    });
    await sendApprovedDraft(t.db, mail, application.id, WEDNESDAY, {});
    expect(mail.sent).toHaveLength(1);
  });

  it('records nothing when Gmail fails to send', async () => {
    const { application } = await approved();
    mail.failNextSend(new Error('Gmail 503'));
    await expect(sendApprovedDraft(t.db, mail, application.id, WEDNESDAY, {})).rejects.toThrow(
      'Gmail 503',
    );
    expect(await load(application.id)).toMatchObject({
      status: 'approved',
      sentAt: null,
      gmailThreadId: null,
    });
    expect(await t.db.select().from(emailSends)).toEqual([]);
  });

  describe('runSending', () => {
    it('sends at most one email per run, oldest approved first, and never waits out the spacing', async () => {
      const first = await approved();
      const second = await approved();

      const run1 = await runSending(t.db, mail, WEDNESDAY, { env: {}, log: quiet });
      expect(run1).toMatchObject({ approved: 2, sent: 1, refusals: [], errors: [] });
      expect((await load(first.application.id)).status).toBe('emailed');
      expect((await load(second.application.id)).status).toBe('approved');

      // Two minutes later the spacing rule stops the run before it tries anything.
      const run2 = await runSending(t.db, mail, new Date(WEDNESDAY.getTime() + minutes(2)), {
        env: {},
        log: quiet,
      });
      expect(run2.sent).toBe(0);
      expect(run2.refusals.map((r) => r.code)).toEqual(['spacing']);

      const run3 = await runSending(t.db, mail, new Date(WEDNESDAY.getTime() + minutes(13)), {
        env: {},
        log: quiet,
      });
      expect(run3.sent).toBe(1);
      expect(mail.sent.map((m) => m.to)).toEqual([first.contact.email, second.contact.email]);
    });

    it("moves past an application whose recipient is outside their window, since the next one's may be open", async () => {
      const american = await approved({ job: { countries: ['US'] } });
      const indian = await approved();
      const run = await runSending(t.db, mail, WEDNESDAY, { env: {}, log: quiet });
      expect(run.sent).toBe(1);
      expect(run.refusals).toMatchObject([
        { applicationId: american.application.id, code: 'outside_hours' },
      ]);
      expect(mail.sent[0]?.to).toBe(indian.contact.email);
    });

    it('stops at the cap without trying further applications', async () => {
      await approved();
      await approved();
      await earlierSends([before(WEDNESDAY, minutes(60))]);
      const run = await runSending(t.db, mail, WEDNESDAY, {
        env: { MAIL_DAILY_CAP: '1' },
        log: quiet,
      });
      expect(run).toMatchObject({ approved: 2, sent: 0 });
      expect(run.refusals.map((r) => r.code)).toEqual(['daily_cap']);
    });

    it('builds the Gmail draft from the saved text when an approved application has none', async () => {
      await seedProfile(t);
      const { application, contact } = await seedApproved(t);
      const run = await runSending(t.db, mail, WEDNESDAY, { env: {}, log: quiet });
      expect(run.sent).toBe(1);
      expect(mail.sent[0]).toMatchObject({
        to: contact.email,
        subject: 'Backend Engineer at Acme',
      });
      expect((await load(application.id)).status).toBe('emailed');
    });

    it('ignores applications that are not approved', async () => {
      const { application } = await approved();
      await t.db
        .update(applications)
        .set({ emailApproved: false, status: 'queued' })
        .where(eq(applications.id, application.id));
      const run = await runSending(t.db, mail, WEDNESDAY, { env: {}, log: quiet });
      expect(run).toEqual({ approved: 0, sent: 0, refusals: [], errors: [] });
      expect(mail.sent).toEqual([]);
    });

    it('reports a Gmail failure and tries the next application', async () => {
      const first = await approved();
      await approved();
      mail.failNextSend(new Error('Gmail 503'));
      const run = await runSending(t.db, mail, WEDNESDAY, { env: {}, log: quiet });
      expect(run.sent).toBe(1);
      expect(run.errors).toEqual([{ applicationId: first.application.id, message: 'Gmail 503' }]);
    });
  });
});
