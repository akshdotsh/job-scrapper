// Alerts worker: runs after each sync and emails new jobs that match the saved searches.
// Single-user tool, so everything goes to ALERT_EMAIL, at most one email per hour.
// Also the day-one alarm: total open jobs dropping more than 10% in a day means an adapter
// broke, not that hiring collapsed.
import { eq, sql } from 'drizzle-orm';
import {
  alertsSent,
  parseJobFilters,
  savedSearches,
  searchJobs,
  type Db,
  type JobListRow,
} from '@branchroles/db';
import { slugify } from '@branchroles/normalizer';

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface Mailer {
  send(email: OutgoingEmail): Promise<void>;
}

/** Resend, when RESEND_API_KEY is set. The API is called through the official client. */
export async function createResendMailer(
  env: NodeJS.ProcessEnv = process.env,
): Promise<Mailer | null> {
  const key = env.RESEND_API_KEY;
  if (!key) return null;
  const { Resend } = await import('resend');
  const client = new Resend(key);
  const from = env.ALERT_FROM ?? 'BranchRoles <alerts@branchroles.com>';
  return {
    async send(email) {
      const { error } = await client.emails.send({ from, ...email });
      if (error) throw new Error(`Resend refused the email: ${error.message}`);
    },
  };
}

const ONE_HOUR_MS = 3_600_000;
const MAX_JOBS_PER_SEARCH = 20;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function jobUrl(
  siteUrl: string,
  job: Pick<JobListRow, 'companySlug' | 'title' | 'publicId'>,
): string {
  return `${siteUrl.replace(/\/$/, '')}/job/${job.companySlug}/${slugify(job.title) || 'job'}-${job.publicId}`;
}

export interface AlertRunResult {
  searches: number;
  matches: number;
  emailed: boolean;
  /** Why no email went out, when none did. */
  reason: string | null;
}

export async function runAlerts(
  db: Db,
  mailer: Mailer | null,
  options: { to?: string; siteUrl?: string; now?: Date } = {},
): Promise<AlertRunResult> {
  const now = options.now ?? new Date();
  const to = options.to ?? process.env.ALERT_EMAIL;
  const siteUrl = options.siteUrl ?? process.env.SITE_URL ?? 'http://localhost:3000';
  const searches = await db.select().from(savedSearches).where(eq(savedSearches.channel, 'email'));
  const result: AlertRunResult = {
    searches: searches.length,
    matches: 0,
    emailed: false,
    reason: null,
  };
  if (searches.length === 0) return { ...result, reason: 'No saved searches' };

  const recent = await db.execute<{ last: Date | null }>(
    sql`select max(sent_at) as last from alerts_sent`,
  );
  const last = recent[0]?.last ? new Date(recent[0].last) : null;
  if (last && now.getTime() - last.getTime() < ONE_HOUR_MS) {
    return { ...result, reason: 'An alert email already went out in the last hour' };
  }

  const sections: { search: (typeof searches)[number]; jobs: JobListRow[] }[] = [];
  for (const search of searches) {
    const filters = parseJobFilters(search.query);
    delete filters.page;
    const since = search.lastRunAt ?? search.createdAt;
    const found = await searchJobs(db, filters, { firstSeenAfter: since, limit: 100, offset: 0 });
    const already = await db
      .select({ jobId: alertsSent.jobId })
      .from(alertsSent)
      .where(eq(alertsSent.savedSearchId, search.id));
    const sentIds = new Set(already.map((a) => a.jobId));
    const fresh = found.filter((j) => !sentIds.has(j.id)).slice(0, MAX_JOBS_PER_SEARCH);
    if (fresh.length > 0) sections.push({ search, jobs: fresh });
    result.matches += fresh.length;
  }

  if (sections.length === 0) return { ...result, reason: 'No new matching jobs' };
  if (!mailer) return { ...result, reason: 'RESEND_API_KEY is not set' };
  if (!to) return { ...result, reason: 'ALERT_EMAIL is not set' };

  const lines: string[] = [];
  const html: string[] = [];
  for (const { search, jobs } of sections) {
    lines.push(`${search.name}`, '');
    html.push(`<h2 style="font-size:16px;margin:24px 0 8px">${escapeHtml(search.name)}</h2><ul>`);
    for (const job of jobs) {
      const url = jobUrl(siteUrl, job);
      const where = job.city ?? job.locationText ?? 'Location not listed';
      lines.push(`- ${job.title}, ${job.companyName} (${where})`, `  ${url}`);
      html.push(
        `<li style="margin:0 0 8px"><a href="${escapeHtml(url)}">${escapeHtml(job.title)}</a>, ` +
          `${escapeHtml(job.companyName)} (${escapeHtml(where)})</li>`,
      );
    }
    lines.push('');
    html.push('</ul>');
  }
  const subject =
    result.matches === 1
      ? '1 new job matches your alerts'
      : `${result.matches} new jobs match your alerts`;
  await mailer.send({ to, subject, text: lines.join('\n'), html: html.join('') });

  // Recorded only after the send succeeded, so a failed email is retried on the next run.
  for (const { search, jobs } of sections) {
    await db
      .insert(alertsSent)
      .values(jobs.map((j) => ({ savedSearchId: search.id, jobId: j.id, sentAt: now })))
      .onConflictDoNothing();
  }
  for (const search of searches) {
    await db.update(savedSearches).set({ lastRunAt: now }).where(eq(savedSearches.id, search.id));
  }
  return { ...result, emailed: true };
}

export interface OpenJobsCheck {
  openNow: number;
  openDayAgo: number;
  /** Fraction dropped, 0 when the count rose or there was nothing a day ago. */
  drop: number;
  alarm: boolean;
}

export const OPEN_JOBS_DROP_ALARM = 0.1;

/** Compares open jobs now with a day ago, both derived from first_seen_at and closed_at. */
export async function checkOpenJobsDrop(db: Db, now: Date = new Date()): Promise<OpenJobsCheck> {
  const dayAgo = new Date(now.getTime() - 24 * ONE_HOUR_MS).toISOString();
  const rows = await db.execute<{ openNow: number; openDayAgo: number }>(sql`
    select
      count(*) filter (where closed_at is null)::int as "openNow",
      count(*) filter (
        where first_seen_at <= ${dayAgo}::timestamptz
          and (closed_at is null or closed_at > ${dayAgo}::timestamptz)
      )::int as "openDayAgo"
    from jobs`);
  const openNow = rows[0]?.openNow ?? 0;
  const openDayAgo = rows[0]?.openDayAgo ?? 0;
  const drop = openDayAgo > 0 ? Math.max(0, (openDayAgo - openNow) / openDayAgo) : 0;
  return { openNow, openDayAgo, drop, alarm: drop > OPEN_JOBS_DROP_ALARM };
}

export async function sendDropAlarm(
  check: OpenJobsCheck,
  mailer: Mailer | null,
  to?: string,
): Promise<boolean> {
  const recipient = to ?? process.env.ALERT_EMAIL;
  if (!check.alarm || !mailer || !recipient) return false;
  const pct = Math.round(check.drop * 100);
  const text =
    `Open jobs fell ${pct}% in a day (${check.openDayAgo} to ${check.openNow}). ` +
    'That usually means an adapter broke, not that hiring collapsed. Check /admin/health.';
  await mailer.send({
    to: recipient,
    subject: `BranchRoles alarm: open jobs dropped ${pct}%`,
    text,
    html: `<p>${escapeHtml(text)}</p>`,
  });
  return true;
}
