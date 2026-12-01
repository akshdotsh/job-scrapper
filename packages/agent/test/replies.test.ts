import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applications, emailSends, suppression } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  fakeClaudeClient,
  fakeMail,
  followupSchema,
  isAutoReply,
  isBounce,
  isStopRequest,
  processReplies,
  sendApprovedDraft,
  sendFollowupDraft,
  SendRefused,
  weeklyStats,
  type FakeMail,
} from '../src/index';
import {
  OWNER,
  quiet,
  resetDb,
  seedApplication,
  seedApproved,
  seedCompany,
  seedJob,
  seedProfile,
  WEDNESDAY,
} from './helpers';

const FOLLOWUP = `Hi,\n\nOne more detail: the sync work I mentioned ran on PostgreSQL. Is a short call possible?\n\nI won't follow up again after this.\n\n${OWNER}`;
const at = (iso: string) => new Date(iso);
// Sent Wednesday 4 March 06:00 UTC, so five working days are up on Wednesday 11 March 06:00 UTC.
const DUE = at('2026-03-11T06:00:00Z');

describe('reading a message', () => {
  const message = (from: string, subject: string, headers: Record<string, string> = {}) => ({
    from,
    subject,
    headers,
  });

  it('spots bounces by sender, subject or report type, but not delay notices', () => {
    expect(isBounce(message('Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'x'))).toBe(
      true,
    );
    expect(isBounce(message('postmaster@acme.test', 'x'))).toBe(true);
    expect(isBounce(message('it@acme.test', 'Undeliverable: Backend Engineer'))).toBe(true);
    expect(
      isBounce(
        message('it@acme.test', 'x', {
          'content-type': 'multipart/report; report-type=delivery-status',
        }),
      ),
    ).toBe(true);
    expect(
      isBounce(message('mailer-daemon@googlemail.com', 'Delivery Status Notification (Delay)')),
    ).toBe(false);
    expect(isBounce(message('sam@acme.test', 'Re: Backend Engineer'))).toBe(false);
  });

  it('spots automatic answers', () => {
    expect(isAutoReply({ headers: { 'auto-submitted': 'auto-replied' } })).toBe(true);
    expect(isAutoReply({ headers: { precedence: 'auto_reply' } })).toBe(true);
    expect(isAutoReply({ headers: { 'auto-submitted': 'no' } })).toBe(false);
    expect(isAutoReply({ headers: {} })).toBe(false);
  });

  it.each([
    'Please unsubscribe me.',
    'Do not contact me again.',
    "Don't contact us about this.",
    'Stop emailing me',
    'Remove me from your list',
    "Not interested, please don't write again",
  ])('reads a stop request: %s', (body) => {
    expect(isStopRequest({ body, snippet: '' })).toBe(true);
  });

  it('does not read a stop request into an ordinary reply or into quoted text', () => {
    expect(isStopRequest({ body: 'Thanks, we are not interested right now.', snippet: '' })).toBe(
      false,
    );
    const quoted =
      'Sure, let us talk.\n\nOn Wed, 4 Mar 2026 at 11:30, Asha wrote:\n> tell me to stop emailing and I will';
    expect(isStopRequest({ body: quoted, snippet: '' })).toBe(false);
  });
});

describe('processReplies', () => {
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
    await seedProfile(t);
    mail = fakeMail();
  });

  const load = async (id: number) => {
    const [row] = await t.db.select().from(applications).where(eq(applications.id, id));
    if (!row) throw new Error('application missing');
    return row;
  };

  /** An application whose first email went out at `sentAt` through the real send path. */
  async function emailed(sentAt = WEDNESDAY, options: Parameters<typeof seedApproved>[1] = {}) {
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
    const sent = await sendApprovedDraft(t.db, mail, seeded.application.id, sentAt, {});
    return { ...seeded, threadId: sent.threadId };
  }

  const followupWriter = (body = FOLLOWUP) => fakeClaudeClient(() => ({ body }));

  it('marks a reply from the contact as replied and labels the thread', async () => {
    const { application, contact, threadId } = await emailed();
    const repliedAt = at('2026-03-05T08:00:00Z');
    mail.receive(threadId, {
      from: `Sam Lee <${contact.email}>`,
      body: 'Thanks, can you do Friday?',
      date: repliedAt,
    });

    const summary = await processReplies(t.db, mail, at('2026-03-05T09:00:00Z'), {
      env: {},
      log: quiet,
    });
    expect(summary).toMatchObject({
      checked: 1,
      replied: 1,
      bounced: 0,
      stopRequests: 0,
      followupsSent: 0,
    });
    expect(await load(application.id)).toMatchObject({ status: 'replied', repliedAt });
    expect(mail.labels.get(threadId)).toEqual(['applied', 'replied']);
    expect(await t.db.select().from(suppression)).toEqual([]);

    // A replied application is finished here: the next run does not read it again.
    const again = await processReplies(t.db, mail, at('2026-03-20T09:00:00Z'), {
      env: {},
      log: quiet,
      claude: followupWriter(),
    });
    expect(again.checked).toBe(0);
  });

  it('counts a reply from a colleague on the same domain', async () => {
    const { application, company, threadId } = await emailed();
    mail.receive(threadId, {
      from: `recruiter@${company.slug}.test`,
      body: 'Sam passed this to me.',
    });
    await processReplies(t.db, mail, at('2026-03-05T09:00:00Z'), { env: {}, log: quiet });
    expect((await load(application.id)).status).toBe('replied');
  });

  it('puts a bounced address on the suppression list and skips the application', async () => {
    const { application, contact, threadId } = await emailed();
    mail.receive(threadId, {
      from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
      subject: 'Delivery Status Notification (Failure)',
      body: 'Address not found',
    });

    const summary = await processReplies(t.db, mail, at('2026-03-04T07:00:00Z'), {
      env: {},
      log: quiet,
    });
    expect(summary).toMatchObject({ bounced: 1, replied: 0 });
    expect((await load(application.id)).status).toBe('skipped');
    expect(await t.db.select().from(suppression)).toMatchObject([
      { email: contact.email, reason: 'bounced' },
    ]);
    expect(mail.labels.get(threadId)).toEqual(['applied']);
  });

  it('honours a stop request: suppression, and the application counts as replied', async () => {
    const { application, contact, threadId } = await emailed();
    mail.receive(threadId, { from: contact.email, body: 'Please remove me from your list.' });

    const summary = await processReplies(t.db, mail, at('2026-03-05T09:00:00Z'), {
      env: {},
      log: quiet,
    });
    expect(summary).toMatchObject({ replied: 1, stopRequests: 1 });
    expect((await load(application.id)).status).toBe('replied');
    expect(await t.db.select().from(suppression)).toMatchObject([
      { email: contact.email, reason: 'asked_to_stop' },
    ]);
  });

  it('ignores an out-of-office message: it is not a reply', async () => {
    const { application, contact, threadId } = await emailed();
    mail.receive(threadId, {
      from: contact.email,
      body: 'I am away until Monday.',
      headers: { 'auto-submitted': 'auto-replied' },
    });
    const summary = await processReplies(t.db, mail, at('2026-03-05T09:00:00Z'), {
      env: {},
      log: quiet,
    });
    expect(summary.replied).toBe(0);
    expect((await load(application.id)).status).toBe('emailed');
  });

  it('sends no follow-up before five working days of silence', async () => {
    const { application } = await emailed();
    const claude = followupWriter();
    // Tuesday: seven calendar days minus one, but only four working days.
    const summary = await processReplies(t.db, mail, at('2026-03-10T06:00:00Z'), {
      env: {},
      log: quiet,
      claude,
    });
    expect(summary).toMatchObject({ checked: 1, followupsSent: 0, followupsHeld: [] });
    expect(claude.calls).toHaveLength(0);
    expect(mail.sent).toHaveLength(1);
    expect((await load(application.id)).followupSentAt).toBeNull();
  });

  it('sends one follow-up after five working days, in the same thread, and never a second', async () => {
    const { application, contact, threadId } = await emailed();
    const claude = followupWriter();

    const summary = await processReplies(t.db, mail, DUE, { env: {}, log: quiet, claude });
    expect(summary).toMatchObject({ followupsSent: 1, followupsHeld: [] });
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1]).toMatchObject({
      to: contact.email,
      subject: 'Re: Backend Engineer at Acme',
      body: FOLLOWUP,
      threadId,
    });
    expect(await load(application.id)).toMatchObject({ status: 'emailed', followupSentAt: DUE });
    const sends = await t.db.select().from(emailSends).orderBy(emailSends.id);
    expect(sends.map((s) => s.kind)).toEqual(['first', 'followup']);
    expect(sends[1]).toMatchObject({ toEmail: contact.email, sentAt: DUE });
    // The text came from the draft tier with the profile in the cached context.
    expect(claude.calls[0]).toMatchObject({ tier: 'draft', schema: followupSchema });
    expect(claude.calls[0]?.cachedContext?.[0]).toContain('Ledger sync');

    // Weeks of further silence: nothing more is sent.
    const later = await processReplies(t.db, mail, at('2026-04-01T06:00:00Z'), {
      env: {},
      log: quiet,
      claude,
    });
    expect(later.followupsSent).toBe(0);
    expect(mail.sent).toHaveLength(2);
    expect(claude.calls).toHaveLength(1);
    // And the send path itself refuses a second one.
    const draft = await mail.createDraft({
      to: contact.email,
      subject: 'Re: x',
      body: 'again',
      threadId,
    });
    await expect(
      sendFollowupDraft(t.db, mail, application.id, draft.draftId, at('2026-04-01T06:00:00Z'), {}),
    ).rejects.toMatchObject({ code: 'not_awaiting_followup' });
  });

  it('works with the worker call shape: options as the third argument, claude optional', async () => {
    await emailed();
    // No claude client: replies are still processed, the due follow-up is held.
    const held = await processReplies(t.db, mail, {
      claude: undefined,
      now: DUE,
      env: {},
      log: quiet,
    });
    expect(held.followupsHeld).toMatchObject([{ reason: 'no_claude_client' }]);
    expect(mail.sent).toHaveLength(1);
    const sent = await processReplies(t.db, mail, {
      claude: followupWriter(),
      now: DUE,
      env: {},
      log: quiet,
    });
    expect(sent.followupsSent).toBe(1);
  });

  it('holds a due follow-up outside the window or at the cap, without a model call', async () => {
    await emailed();
    const claude = followupWriter();
    const saturday = await processReplies(t.db, mail, at('2026-03-14T06:00:00Z'), {
      env: {},
      log: quiet,
      claude,
    });
    expect(saturday.followupsHeld).toMatchObject([{ reason: 'weekend' }]);
    const evening = await processReplies(t.db, mail, at('2026-03-11T14:00:00Z'), {
      env: {},
      log: quiet,
      claude,
    });
    expect(evening.followupsHeld).toMatchObject([{ reason: 'outside_hours' }]);
    const capped = await processReplies(t.db, mail, DUE, {
      env: { MAIL_DAILY_CAP: '0' },
      log: quiet,
      claude,
    });
    expect(capped.followupsHeld).toMatchObject([{ reason: 'daily_cap' }]);
    expect(claude.calls).toHaveLength(0);
    expect(mail.sent).toHaveLength(1);
  });

  it('follows up with one application per run: the spacing rule covers follow-ups too', async () => {
    await emailed(WEDNESDAY);
    await emailed(at('2026-03-04T07:00:00Z'));
    const claude = followupWriter();
    const summary = await processReplies(t.db, mail, at('2026-03-11T08:00:00Z'), {
      env: {},
      log: quiet,
      claude,
    });
    expect(summary.followupsSent).toBe(1);
    expect(summary.followupsHeld).toMatchObject([{ reason: 'spacing' }]);
    expect(claude.calls).toHaveLength(1);
  });

  it('does not follow up with a suppressed recipient', async () => {
    const { contact } = await emailed();
    await t.db.insert(suppression).values({ email: contact.email, reason: 'manual' });
    const claude = followupWriter();
    const summary = await processReplies(t.db, mail, DUE, { env: {}, log: quiet, claude });
    expect(summary.followupsHeld).toMatchObject([{ reason: 'suppressed' }]);
    expect(mail.sent).toHaveLength(1);
  });

  it('does not send follow-up text that breaks the content rules', async () => {
    const { application } = await emailed();
    const claude = followupWriter('Just bumping this to the top of your inbox!');
    const summary = await processReplies(t.db, mail, DUE, { env: {}, log: quiet, claude });
    expect(summary.followupsHeld).toMatchObject([{ reason: 'draft_rules' }]);
    expect(claude.calls).toHaveLength(2);
    expect(mail.sent).toHaveLength(1);
    expect((await load(application.id)).followupSentAt).toBeNull();
  });

  it('refuses a follow-up through the send path before the five working days are up', async () => {
    const { application, contact, threadId } = await emailed();
    const draft = await mail.createDraft({
      to: contact.email,
      subject: 'Re: x',
      body: FOLLOWUP,
      threadId,
    });
    const error = await sendFollowupDraft(
      t.db,
      mail,
      application.id,
      draft.draftId,
      at('2026-03-10T06:00:00Z'),
      {},
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SendRefused);
    expect((error as SendRefused).code).toBe('followup_too_early');
    expect(mail.sent).toHaveLength(1);
  });

  describe('weeklyStats', () => {
    it('counts applications by status, reply rate per week and the bounce rate', async () => {
      // Week of 2 March: three emails, one reply, one bounce. Week of 9 March: one email.
      const replied = await emailed(at('2026-03-02T06:00:00Z'));
      const bounced = await emailed(at('2026-03-03T06:00:00Z'));
      await emailed(at('2026-03-04T06:00:00Z'));
      await emailed(at('2026-03-09T06:00:00Z'));
      await seedApplication(t, await seedJob(t, await seedCompany(t)));
      mail.receive(replied.threadId, { from: replied.contact.email, body: 'Let us talk.' });
      mail.receive(bounced.threadId, {
        from: 'mailer-daemon@googlemail.com',
        subject: 'Undeliverable',
      });
      await processReplies(t.db, mail, at('2026-03-09T07:00:00Z'), { env: {}, log: quiet });

      const stats = await weeklyStats(t.db, at('2026-03-10T00:00:00Z'));
      expect(stats.byStatus).toMatchObject({
        queued: 1,
        emailed: 2,
        replied: 1,
        skipped: 1,
        approved: 0,
        interview: 0,
      });
      expect(stats.weeks).toEqual([
        { weekStart: '2026-03-09', sent: 1, replied: 0, replyRate: 0 },
        { weekStart: '2026-03-02', sent: 3, replied: 1, replyRate: 1 / 3 },
      ]);
      expect(stats.bounce.allTime).toEqual({ recipients: 4, bounced: 1, rate: 0.25 });
      expect(stats.bounce.last30Days.rate).toBe(0.25);
      // Over 2%: not the moment to raise the cap. The number is reported, nothing changes it.
      expect(stats.bounceRateOk).toBe(false);
    });

    it('reports no rate when nothing was sent', async () => {
      const stats = await weeklyStats(t.db, WEDNESDAY);
      expect(stats.weeks).toEqual([]);
      expect(stats.bounce.allTime).toEqual({ recipients: 0, bounced: 0, rate: null });
      expect(stats.bounceRateOk).toBe(false);
    });
  });
});
