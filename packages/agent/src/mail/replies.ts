// `pnpm worker replies`: reads the thread of every emailed application. A reply marks it
// replied, a bounce or a stop request goes to the suppression list, and five working days of
// silence earn exactly one follow-up in the same thread.
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { applications, companies, contacts, jobs, type Db } from '@branchroles/db';
import type { ClaudeClient } from '../claude-types';
import { isSuppressed } from '../contacts';
import { defaultLog, type Log } from '../context';
import { draftFollowup } from '../drafting';
import { loadProfile } from '../profile-store';
import { addWorkingDays, FOLLOWUP_WORKING_DAYS, recipientTimeZone } from './rules';
import { GLOBAL_REFUSALS, SendRefused, sendFollowupDraft, sendingBlocked, suppress } from './send';
import type { MailMessage, MailProvider } from './types';

type Env = Record<string, string | undefined>;

const BOUNCE_SENDER = /mailer-daemon|postmaster/i;
const BOUNCE_SUBJECT =
  /delivery status notification|undeliverable|undelivered mail|delivery (?:has )?failed|failure notice|returned mail|mail delivery (?:failed|subsystem)|address not found|message not delivered/i;
// A delay notice is not a bounce: the server is still trying.
const DELAY_SUBJECT = /\(delay\)|delayed|delay notification/i;

const STOP_REQUEST =
  /\bunsubscribe\b|\bdo not contact\b|\bdon['’]?t contact\b|\bstop (?:emailing|contacting|mailing|writing)\b|\bremove me\b|\bnot interested,? please don['’]?t\b|\bplease don['’]?t (?:email|contact|write)\b/i;

export function isBounce(message: Pick<MailMessage, 'from' | 'subject' | 'headers'>): boolean {
  if (DELAY_SUBJECT.test(message.subject)) return false;
  if (BOUNCE_SENDER.test(message.from)) return true;
  if (BOUNCE_SUBJECT.test(message.subject)) return true;
  return /report-type=["']?delivery-status/i.test(message.headers['content-type'] ?? '');
}

/** Out-of-office and other automatic answers: neither a reply nor a reason to stop. */
export function isAutoReply(message: Pick<MailMessage, 'headers'>): boolean {
  const h = message.headers;
  const auto = (h['auto-submitted'] ?? '').toLowerCase();
  return (
    (auto !== '' && auto !== 'no') ||
    'x-autoreply' in h ||
    'x-autorespond' in h ||
    /auto[_-]?reply/i.test(h['precedence'] ?? '')
  );
}

/** The reply's own words: quoted lines and everything under "On ... wrote:" are dropped. */
export function unquoted(body: string): string {
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (
      /^On .{0,200}wrote:\s*$/i.test(line.trim()) ||
      /^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())
    )
      break;
    if (!line.trimStart().startsWith('>')) lines.push(line);
  }
  return lines.join('\n');
}

export function isStopRequest(message: Pick<MailMessage, 'body' | 'snippet'>): boolean {
  return STOP_REQUEST.test(unquoted(message.body || message.snippet));
}

export interface RepliesSummary {
  /** Emailed applications whose thread was read. */
  checked: number;
  replied: number;
  bounced: number;
  stopRequests: number;
  followupsSent: number;
  /** Follow-ups that were due but not sent, with the rule that stopped each. */
  followupsHeld: { applicationId: number; reason: string }[];
  errors: { applicationId: number; message: string }[];
}

export interface RepliesOptions {
  /** Writes the follow-up text. Without it, replies are processed but no follow-up is sent. */
  claude?: ClaudeClient;
  /** The current time. Tests pass a fixed value. */
  now?: Date;
  env?: Env;
  log?: Log;
}

/**
 * Called as processReplies(db, mail, { claude }) by the worker, or with a fixed time as
 * processReplies(db, mail, now, { claude }).
 */
export async function processReplies(
  db: Db,
  mail: MailProvider,
  nowOrOptions: Date | RepliesOptions = {},
  moreOptions: RepliesOptions = {},
): Promise<RepliesSummary> {
  const options =
    nowOrOptions instanceof Date ? { ...moreOptions, now: nowOrOptions } : nowOrOptions;
  const now = options.now ?? new Date();
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const summary: RepliesSummary = {
    checked: 0,
    replied: 0,
    bounced: 0,
    stopRequests: 0,
    followupsSent: 0,
    followupsHeld: [],
    errors: [],
  };

  const emailed = await db
    .select({
      application: applications,
      contact: contacts,
      job: jobs,
      companyName: companies.name,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(companies, eq(companies.id, jobs.companyId))
    .innerJoin(contacts, eq(contacts.id, applications.contactId))
    .where(and(eq(applications.status, 'emailed'), isNotNull(applications.gmailThreadId)))
    .orderBy(asc(applications.sentAt), asc(applications.id));

  let sendingStopped = false;
  for (const { application, contact, job, companyName } of emailed) {
    const threadId = application.gmailThreadId;
    if (!threadId) continue;
    try {
      const thread = await mail.getThread(threadId);
      summary.checked += 1;
      const incoming = thread.messages.filter((m) => !m.sentByMe);

      if (incoming.some(isBounce)) {
        await suppress(db, contact.email, 'bounced');
        await db
          .update(applications)
          .set({ status: 'skipped', updatedAt: now })
          .where(eq(applications.id, application.id));
        summary.bounced += 1;
        continue;
      }

      // Any person answering in the thread ends the silence, whichever address they use.
      const replies = incoming.filter((m) => !isBounce(m) && !isAutoReply(m));
      const first = replies[0];
      if (first) {
        if (replies.some(isStopRequest)) {
          await suppress(db, contact.email, 'asked_to_stop');
          summary.stopRequests += 1;
        }
        await db
          .update(applications)
          .set({ status: 'replied', repliedAt: first.date ?? now, updatedAt: now })
          .where(eq(applications.id, application.id));
        await mail.labelThread(threadId, 'replied').catch(() => undefined);
        summary.replied += 1;
        continue;
      }

      // Silence. One follow-up, once, after five working days.
      if (application.followupSentAt || !application.sentAt) continue;
      const zone = recipientTimeZone(job.countries, env);
      if (now < addWorkingDays(application.sentAt, FOLLOWUP_WORKING_DAYS, zone)) continue;

      const hold = (reason: string) =>
        summary.followupsHeld.push({ applicationId: application.id, reason });
      if (sendingStopped) {
        hold('spacing');
        continue;
      }
      if (!options.claude) {
        hold('no_claude_client');
        continue;
      }
      if (await isSuppressed(db, contact.email)) {
        hold('suppressed');
        continue;
      }
      // Check the rules before paying for a model call.
      const blocked = await sendingBlocked(db, now, job.countries, env);
      if (blocked) {
        hold(blocked.code);
        if (GLOBAL_REFUSALS.includes(blocked.code)) sendingStopped = true;
        continue;
      }
      const stored = await loadProfile(db);
      if (!stored || !application.emailSubject || !application.emailBody) {
        hold('no_profile_or_text');
        continue;
      }
      const body = await draftFollowup(options.claude, {
        profile: stored.data,
        subject: application.emailSubject,
        firstEmail: application.emailBody,
        jobTitle: job.title,
        companyName,
      });
      if (!body) {
        hold('draft_rules');
        continue;
      }
      const subject = /^re:/i.test(application.emailSubject)
        ? application.emailSubject
        : `Re: ${application.emailSubject}`;
      const draft = await mail.createDraft({ to: contact.email, subject, body, threadId });
      try {
        await sendFollowupDraft(db, mail, application.id, draft.draftId, now, env);
        summary.followupsSent += 1;
        // After a send the spacing rule blocks the next one for minutes: stop trying.
        sendingStopped = true;
      } catch (error) {
        if (!(error instanceof SendRefused)) throw error;
        hold(error.code);
        if (GLOBAL_REFUSALS.includes(error.code)) sendingStopped = true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      summary.errors.push({ applicationId: application.id, message });
      log(`replies: application ${application.id} failed: ${message}`);
    }
  }
  return summary;
}
