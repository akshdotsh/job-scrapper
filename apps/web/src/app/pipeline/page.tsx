import type { Metadata } from 'next';
import Link from 'next/link';
import { APPLICATION_STATUSES, getDb } from '@branchroles/db';
import { moveApplicationAction } from '@/lib/actions/queue';
import { requireSession } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import {
  getPipeline,
  getStatusCounts,
  getSuppressionCounts,
  getWeeklyReplyRate,
} from '@/lib/queries/queue';
import { jobPath } from '@/lib/urls';

export const metadata: Metadata = { title: 'Pipeline' };

const STATUS_LABELS: Record<string, string> = {
  queued: 'Queued',
  needs_input: 'Needs input',
  approved: 'Approved',
  emailed: 'Emailed',
  form_submitted: 'Form submitted',
  replied: 'Replied',
  interview: 'Interview',
  rejected: 'Rejected',
  skipped: 'Skipped',
};

export default async function PipelinePage() {
  await requireSession('/pipeline');
  const db = getDb();
  const [counts, rows, weeks, suppression] = await Promise.all([
    getStatusCounts(db),
    getPipeline(db),
    getWeeklyReplyRate(db),
    getSuppressionCounts(db),
  ]);

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-[26px] font-semibold leading-tight">Pipeline</h1>
        <Link href="/queue" className="btn btn-outline">
          Open the approval queue
        </Link>
      </div>

      <section aria-labelledby="status-title" className="flex flex-col gap-3">
        <h2 id="status-title" className="text-[17px] font-semibold">
          Applications by status
        </h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {APPLICATION_STATUSES.map((status) => (
            <div key={status} className="card flex flex-col gap-1 p-4">
              <dt className="text-[13px] font-semibold text-muted">
                {STATUS_LABELS[status] ?? status}
              </dt>
              <dd className="font-display text-[26px] font-semibold leading-tight">
                {counts[status] ?? 0}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="rate-title" className="card flex flex-col gap-3 p-5">
        <h2 id="rate-title" className="text-[17px] font-semibold">
          Reply rate per week
        </h2>
        <p className="text-sm text-muted">
          Bounced addresses: {suppression.bounces}. Addresses never to email again:{' '}
          {suppression.total}.
        </p>
        {weeks.length === 0 ? (
          <p className="text-[15px] text-ink-3">No emails have been sent yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Week
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Emailed
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Replied
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Reply rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={week.week} className="border-t border-line">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">
                      {week.week}
                    </th>
                    <td className="py-2 pr-3 text-right tabular-nums">{week.emailed}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{week.replied}</td>
                    <td className="py-2 text-right tabular-nums">
                      {week.emailed > 0
                        ? `${Math.round((week.replied / week.emailed) * 100)}%`
                        : '0%'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="apps-title" className="card flex flex-col gap-3 p-5">
        <h2 id="apps-title" className="text-[17px] font-semibold">
          Applications
        </h2>
        {rows.length === 0 ? (
          <p className="text-[15px] text-ink-3">
            Nothing here yet. The worker&apos;s score step adds applications for jobs that match
            your target rules.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Job
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Company
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Score
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Status
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Sent
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Replied
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Move to
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-line">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">
                      <Link href={jobPath(row)} className="link">
                        {row.title}
                      </Link>
                    </th>
                    <td className="py-2 pr-3">{row.companyName}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.score}</td>
                    <td className="py-2 pr-3">
                      <span className="chip !py-0.5 text-xs font-semibold">
                        {STATUS_LABELS[row.status] ?? row.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3">{row.sentAt ? formatDate(row.sentAt) : ''}</td>
                    <td className="py-2 pr-3">{row.repliedAt ? formatDate(row.repliedAt) : ''}</td>
                    <td className="py-2">
                      <form action={moveApplicationAction} className="flex gap-2">
                        <input type="hidden" name="id" value={row.id} />
                        <button
                          type="submit"
                          name="status"
                          value="interview"
                          disabled={row.status === 'interview'}
                          className="btn btn-outline !min-h-11 !px-3.5 text-sm disabled:opacity-50"
                          aria-label={`Move ${row.title} at ${row.companyName} to interview`}
                        >
                          Interview
                        </button>
                        <button
                          type="submit"
                          name="status"
                          value="rejected"
                          disabled={row.status === 'rejected'}
                          className="btn btn-plain !min-h-11 !px-3.5 text-sm disabled:opacity-50"
                          aria-label={`Move ${row.title} at ${row.companyName} to rejected`}
                        >
                          Rejected
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
