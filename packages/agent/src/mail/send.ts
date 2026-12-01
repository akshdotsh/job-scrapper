// The sending rules, enforced in code. sendWithRules() below is the only place in the repo
// that calls MailProvider.sendDraft(): everything that sends (the worker, the MCP server,
// follow-ups) goes through it, inside one transaction that holds a lock, so two processes
// cannot both slip past the daily cap or the spacing rule.
import { existsSync } from 'node:fs';
import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  applications,
  contacts,
  emailSends,
  jobs,
  suppression,
  type Application,
  type Contact,
  type Db,
} from '@branchroles/db';
import { defaultLog, type Log } from '../context';
import { loadProfile } from '../profile-store';
import {
  addWorkingDays,
  dailyCap,
  FOLLOWUP_WORKING_DAYS,
  outsideWindow,
  recipientTimeZone,
  spacingSeconds,
} from './rules';
import type { MailProvider } from './types';

export type SendRefusalCode =
  | 'not_found'
  | 'not_approved'
  | 'no_draft'
  | 'no_contact'
  | 'contact_unverified'
  | 'suppressed'
  | 'company_live_contact'
  | 'recipient_already_contacted'
  | 'not_awaiting_followup'
  | 'followup_too_early'
  | 'daily_cap'
  | 'spacing'
  | 'weekend'
  | 'outside_hours';

/** The send was not allowed. `code` says which rule stopped it. */
export class SendRefused extends Error {
  constructor(
    readonly code: SendRefusalCode,
    message: string,
    /** For spacing: when the next send becomes possible. */
    readonly retryAt?: Date,
  ) {
    super(message);
    this.name = 'SendRefused';
  }
}

/** Refusals that hold for every recipient right now, so there is no point trying another. */
export const GLOBAL_REFUSALS: readonly SendRefusalCode[] = ['daily_cap', 'spacing'];

/** Statuses that mean the company is already being talked to. */
const LIVE_STATUSES = ['emailed', 'replied', 'interview'] as const;

type Env = Record<string, string | undefined>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Queryable = Db | Tx;

// Arbitrary constant: the advisory lock every send takes.
const SEND_LOCK = 4_815_162_342;

const lower = (email: string) => email.trim().toLowerCase();

/** Manual, posting and company-page contacts were published by a person or the employer. */
export function contactIsVerified(contact: Pick<Contact, 'verified' | 'source'>): boolean {
  return contact.verified || ['manual', 'posting', 'company_page'].includes(contact.source);
}

async function inSuppression(q: Queryable, email: string): Promise<boolean> {
  const rows = await q
    .select({ email: suppression.email })
    .from(suppression)
    .where(eq(sql`lower(${suppression.email})`, lower(email)));
  return rows.length > 0;
}

/** Adds an address to the suppression list. The first reason recorded is kept. */
export async function suppress(
  db: Queryable,
  email: string,
  reason: 'bounced' | 'asked_to_stop' | 'manual',
): Promise<void> {
  await db
    .insert(suppression)
    .values({ email: lower(email), reason })
    .onConflictDoNothing();
}

/** Throws when the daily cap is reached or the gap since the last send is too short. */
async function checkCapAndSpacing(q: Queryable, now: Date, env: Env): Promise<void> {
  const cap = dailyCap(env);
  // A rolling 24 hours rather than a calendar day: never more than the cap in any 24 hours.
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [counted] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(emailSends)
    .where(gt(emailSends.sentAt, since));
  if ((counted?.n ?? 0) >= cap) {
    throw new SendRefused('daily_cap', `The daily cap of ${cap} emails is reached.`);
  }

  const [last] = await q
    .select({ id: emailSends.id, sentAt: emailSends.sentAt })
    .from(emailSends)
    .orderBy(desc(emailSends.sentAt), desc(emailSends.id))
    .limit(1);
  if (last) {
    const next = new Date(last.sentAt.getTime() + spacingSeconds(last.id) * 1000);
    if (now < next) {
      throw new SendRefused(
        'spacing',
        `Too soon after the last email. The next one can go at ${next.toISOString()}.`,
        next,
      );
    }
  }
}

function checkWindow(now: Date, countries: readonly string[], env: Env): void {
  const zone = recipientTimeZone(countries, env);
  const reason = outsideWindow(now, zone);
  if (reason === 'weekend') {
    throw new SendRefused('weekend', `It is the weekend for the recipient (${zone}).`);
  }
  if (reason === 'outside_hours') {
    throw new SendRefused(
      'outside_hours',
      `It is outside 09:30 to 17:30 for the recipient (${zone}).`,
    );
  }
}

/**
 * The cap, spacing and window rules alone, without sending. Used to avoid model calls and
 * draft creation when nothing could be sent anyway. Returns the refusal, or null.
 */
export async function sendingBlocked(
  db: Db,
  now: Date,
  countries?: readonly string[],
  env: Env = process.env,
): Promise<SendRefused | null> {
  try {
    await checkCapAndSpacing(db, now, env);
    if (countries) checkWindow(now, countries, env);
    return null;
  } catch (error) {
    if (error instanceof SendRefused) return error;
    throw error;
  }
}

interface SendRequest {
  applicationId: number;
  kind: 'first' | 'followup';
  /** Follow-ups pass their own draft; a first email uses the application's stored draft. */
  draftId?: string;
  now: Date;
  env: Env;
}

export interface SendResult {
  applicationId: number;
  messageId: string;
  threadId: string;
}

async function sendWithRules(
  db: Db,
  mail: MailProvider,
  request: SendRequest,
): Promise<SendResult> {
  const { applicationId, kind, now, env } = request;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SEND_LOCK})`);

    const [row] = await tx
      .select({
        application: applications,
        contact: contacts,
        companyId: jobs.companyId,
        countries: jobs.countries,
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .leftJoin(contacts, eq(contacts.id, applications.contactId))
      .where(eq(applications.id, applicationId));
    if (!row) throw new SendRefused('not_found', `There is no application ${applicationId}.`);
    const { application, contact } = row;

    let draftId: string;
    if (kind === 'first') {
      if (!application.emailApproved || application.status !== 'approved') {
        throw new SendRefused('not_approved', 'This draft has not been approved.');
      }
      if (!application.gmailDraftId) {
        throw new SendRefused('no_draft', 'The application has no Gmail draft.');
      }
      draftId = application.gmailDraftId;
    } else {
      if (
        application.status !== 'emailed' ||
        application.followupSentAt !== null ||
        application.sentAt === null ||
        !request.draftId
      ) {
        throw new SendRefused(
          'not_awaiting_followup',
          'A follow-up goes only to an emailed application that has had none.',
        );
      }
      draftId = request.draftId;
    }

    if (!contact) throw new SendRefused('no_contact', 'The application has no contact.');
    if (!contactIsVerified(contact)) {
      throw new SendRefused('contact_unverified', 'The contact address was never verified.');
    }
    if (await inSuppression(tx, contact.email)) {
      throw new SendRefused('suppressed', 'The recipient is on the suppression list.');
    }

    if (kind === 'first') {
      // One live contact per company.
      const live = await tx
        .select({ id: applications.id })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(
          and(
            eq(jobs.companyId, row.companyId),
            ne(applications.id, applicationId),
            inArray(applications.status, [...LIVE_STATUSES]),
          ),
        )
        .limit(1);
      if (live.length > 0) {
        throw new SendRefused(
          'company_live_contact',
          'Another application at this company already has a live conversation.',
        );
      }
      // No second first-email to a person, whichever application it comes from.
      const earlier = await tx
        .select({ id: emailSends.id })
        .from(emailSends)
        .where(
          and(
            eq(sql`lower(${emailSends.toEmail})`, lower(contact.email)),
            ne(emailSends.applicationId, applicationId),
          ),
        )
        .limit(1);
      if (earlier.length > 0) {
        throw new SendRefused(
          'recipient_already_contacted',
          'This recipient was already emailed for another application.',
        );
      }
    } else {
      const zone = recipientTimeZone(row.countries, env);
      const due = addWorkingDays(application.sentAt ?? now, FOLLOWUP_WORKING_DAYS, zone);
      if (now < due) {
        throw new SendRefused(
          'followup_too_early',
          `A follow-up needs ${FOLLOWUP_WORKING_DAYS} working days of silence.`,
          due,
        );
      }
    }

    await checkCapAndSpacing(tx, now, env);
    checkWindow(now, row.countries, env);

    // Claim the application first. If its state changed since it was read, nothing is sent;
    // if the send itself fails, the transaction rolls this back.
    const claimed =
      kind === 'first'
        ? await tx
            .update(applications)
            .set({ status: 'emailed', sentAt: now, updatedAt: now })
            .where(
              and(
                eq(applications.id, applicationId),
                eq(applications.status, 'approved'),
                eq(applications.emailApproved, true),
              ),
            )
            .returning({ id: applications.id })
        : await tx
            .update(applications)
            .set({ followupSentAt: now, updatedAt: now })
            .where(
              and(
                eq(applications.id, applicationId),
                eq(applications.status, 'emailed'),
                isNull(applications.followupSentAt),
              ),
            )
            .returning({ id: applications.id });
    if (claimed.length === 0) {
      throw new SendRefused('not_approved', 'The application changed while it was being sent.');
    }

    const sent = await mail.sendDraft(draftId);

    await tx.insert(emailSends).values({
      applicationId,
      toEmail: lower(contact.email),
      kind,
      gmailMessageId: sent.messageId,
      sentAt: now,
    });
    if (kind === 'first') {
      await tx
        .update(applications)
        .set({ gmailThreadId: sent.threadId })
        .where(eq(applications.id, applicationId));
    }
    return { applicationId, messageId: sent.messageId, threadId: sent.threadId };
  });
}

/**
 * Sends an application's first email. Refuses (throws SendRefused) unless the application is
 * approved, has a draft and a verified contact, the recipient is not suppressed, no other
 * application at the company is live, and the cap, spacing and time-window rules all allow it.
 */
export async function sendApprovedDraft(
  db: Db,
  mail: MailProvider,
  applicationId: number,
  now: Date = new Date(),
  env: Env = process.env,
): Promise<SendResult> {
  const result = await sendWithRules(db, mail, { applicationId, kind: 'first', now, env });
  // The email is out; a failed label must not look like a failed send.
  await mail.labelThread(result.threadId, 'applied').catch(() => undefined);
  return result;
}

/** Sends the one follow-up, in the same thread, under the same rules. */
export async function sendFollowupDraft(
  db: Db,
  mail: MailProvider,
  applicationId: number,
  draftId: string,
  now: Date = new Date(),
  env: Env = process.env,
): Promise<SendResult> {
  return sendWithRules(db, mail, { applicationId, kind: 'followup', draftId, now, env });
}

export async function findApplicationByDraftId(
  db: Db,
  draftId: string,
): Promise<Application | null> {
  const [row] = await db.select().from(applications).where(eq(applications.gmailDraftId, draftId));
  return row ?? null;
}

/**
 * Creates the Gmail draft for an application from its saved subject and body, with the resume
 * attached, and stores the draft id. Editing the text afterwards? Clear gmail_draft_id and the
 * next `worker send` builds a fresh draft from the saved text.
 */
export async function createDraftForApplication(
  db: Db,
  mail: MailProvider,
  applicationId: number,
): Promise<string> {
  const [row] = await db
    .select({ application: applications, contact: contacts })
    .from(applications)
    .leftJoin(contacts, eq(contacts.id, applications.contactId))
    .where(eq(applications.id, applicationId));
  if (!row) throw new SendRefused('not_found', `There is no application ${applicationId}.`);
  const { application, contact } = row;
  if (!contact) throw new SendRefused('no_contact', 'The application has no contact.');
  if (!application.emailSubject || !application.emailBody) {
    throw new SendRefused('no_draft', 'The application has no saved email text.');
  }
  if (await inSuppression(db, contact.email)) {
    throw new SendRefused('suppressed', 'The recipient is on the suppression list.');
  }
  const stored = await loadProfile(db);
  const resume = stored && existsSync(stored.resumePath) ? stored.resumePath : undefined;
  const draft = await mail.createDraft({
    to: contact.email,
    subject: application.emailSubject,
    body: application.emailBody,
    attachmentPath: resume,
    attachmentName: resume && stored ? `${stored.data.profile.fullName} - Resume.pdf` : undefined,
  });
  await db
    .update(applications)
    .set({ gmailDraftId: draft.draftId, updatedAt: new Date() })
    .where(eq(applications.id, applicationId));
  return draft.draftId;
}

export interface SendingSummary {
  /** Approved applications waiting to be sent when the run started. */
  approved: number;
  sent: number;
  refusals: { applicationId: number | null; code: SendRefusalCode; message: string }[];
  /** Failures that are not rule refusals (Gmail errors). */
  errors: { applicationId: number; message: string }[];
}

/**
 * `pnpm worker send`. Tries approved applications oldest first and sends at most one email per
 * run: after a send the spacing rule blocks the next for 5 to 12 minutes, and this never
 * sleeps to wait that out. Run it on a schedule (every few minutes) instead.
 */
export async function runSending(
  db: Db,
  mail: MailProvider,
  now: Date = new Date(),
  options: { env?: Env; log?: Log } = {},
): Promise<SendingSummary> {
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const approved = await db
    .select({ id: applications.id, gmailDraftId: applications.gmailDraftId })
    .from(applications)
    .where(and(eq(applications.status, 'approved'), eq(applications.emailApproved, true)))
    .orderBy(asc(applications.createdAt), asc(applications.id));
  const summary: SendingSummary = { approved: approved.length, sent: 0, refusals: [], errors: [] };
  if (approved.length === 0) return summary;

  const blocked = await sendingBlocked(db, now, undefined, env);
  if (blocked) {
    summary.refusals.push({ applicationId: null, code: blocked.code, message: blocked.message });
    return summary;
  }

  for (const application of approved) {
    try {
      if (!application.gmailDraftId) await createDraftForApplication(db, mail, application.id);
      await sendApprovedDraft(db, mail, application.id, now, env);
      summary.sent += 1;
      break;
    } catch (error) {
      if (error instanceof SendRefused) {
        summary.refusals.push({
          applicationId: application.id,
          code: error.code,
          message: error.message,
        });
        // The cap and the spacing hold for everyone. The time window depends on the
        // recipient's zone, so the next application may still be sendable.
        if (GLOBAL_REFUSALS.includes(error.code)) break;
        continue;
      }
      const message = error instanceof Error ? error.message : String(error);
      summary.errors.push({ applicationId: application.id, message });
      log(`send: application ${application.id} failed: ${message}`);
    }
  }
  return summary;
}
