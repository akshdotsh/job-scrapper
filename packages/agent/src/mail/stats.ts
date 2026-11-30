// Numbers for the Pipeline page: applications by status, reply rate per week, and the bounce
// rate. The guide says to raise the daily cap only while bounces stay under 2%: the rate is
// reported here and nothing raises the cap automatically.
import { sql } from 'drizzle-orm';
import { APPLICATION_STATUSES, type ApplicationStatus, type Db } from '@branchroles/db';

export const BOUNCE_RATE_LIMIT = 0.02;

export interface WeekStats {
  /** The Monday the week starts on (UTC), as YYYY-MM-DD. */
  weekStart: string;
  /** First emails sent that week. */
  sent: number;
  /** Of those, the ones that got a reply (whenever it came). */
  replied: number;
  /** replied / sent. */
  replyRate: number;
}

export interface BounceStats {
  /** People emailed. */
  recipients: number;
  /** Of those, the ones whose address bounced. */
  bounced: number;
  /** bounced / recipients, or null when nobody was emailed. */
  rate: number | null;
}

export interface PipelineStats {
  byStatus: Record<ApplicationStatus, number>;
  /** Newest week first. */
  weeks: WeekStats[];
  bounce: { allTime: BounceStats; last30Days: BounceStats };
  /** True while the 30-day bounce rate is under 2%: the guide's condition for raising the cap. */
  bounceRateOk: boolean;
}

async function bounceStats(db: Db, since: Date | null): Promise<BounceStats> {
  const window = since ? sql`and s.sent_at >= ${since.toISOString()}::timestamptz` : sql``;
  const [row] = await db.execute<{ recipients: number; bounced: number }>(sql`
    select
      count(distinct lower(s.to_email))::int as recipients,
      count(distinct lower(s.to_email)) filter (where x.email is not null)::int as bounced
    from email_sends s
    left join suppression x on lower(x.email) = lower(s.to_email) and x.reason = 'bounced'
    where s.kind = 'first' ${window}`);
  const recipients = Number(row?.recipients ?? 0);
  const bounced = Number(row?.bounced ?? 0);
  return { recipients, bounced, rate: recipients === 0 ? null : bounced / recipients };
}

export async function weeklyStats(db: Db, now: Date = new Date()): Promise<PipelineStats> {
  const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<
    ApplicationStatus,
    number
  >;
  const statusRows = await db.execute<{ status: ApplicationStatus; n: number }>(
    sql`select status, count(*)::int as n from applications group by status`,
  );
  for (const row of statusRows) byStatus[row.status] = Number(row.n);

  const weekRows = await db.execute<{ week_start: string; sent: number; replied: number }>(sql`
    select
      to_char(date_trunc('week', sent_at at time zone 'UTC'), 'YYYY-MM-DD') as week_start,
      count(*)::int as sent,
      count(*) filter (where replied_at is not null)::int as replied
    from applications
    where sent_at is not null
    group by 1
    order by 1 desc`);
  const weeks = weekRows.map((row) => {
    const sent = Number(row.sent);
    const replied = Number(row.replied);
    return { weekStart: row.week_start, sent, replied, replyRate: sent === 0 ? 0 : replied / sent };
  });

  const allTime = await bounceStats(db, null);
  const last30Days = await bounceStats(db, new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
  return {
    byStatus,
    weeks,
    bounce: { allTime, last30Days },
    bounceRateOk: last30Days.rate !== null && last30Days.rate < BOUNCE_RATE_LIMIT,
  };
}
