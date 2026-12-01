import type { Metadata } from 'next';
import { getDb } from '@branchroles/db';
import { AlertIcon } from '@/components/icons';
import { requireSession } from '@/lib/auth';
import { agoLong, formatDate, providerLabel } from '@/lib/format';
import {
  getDailyJobCounts,
  getFailingSources,
  getHealthTotals,
  getSourcesByStatus,
  openJobsDrop,
} from '@/lib/queries/health';

export const metadata: Metadata = { title: 'Health' };

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="card flex flex-col gap-1 p-4">
      <dt className="text-[13px] font-semibold text-muted">{label}</dt>
      <dd className="font-display text-[26px] font-semibold leading-tight">{value}</dd>
      {note ? <dd className="text-[13px] text-muted">{note}</dd> : null}
    </div>
  );
}

const n = (value: number) => value.toLocaleString('en-US');

export default async function HealthPage() {
  await requireSession('/admin/health');
  const db = getDb();
  const now = new Date();
  const [totals, byStatus, daily, failing] = await Promise.all([
    getHealthTotals(db),
    getSourcesByStatus(db),
    getDailyJobCounts(db, 14),
    getFailingSources(db, 20),
  ]);
  const drop = openJobsDrop(totals.openJobs, totals.openJobsYesterday);
  const peak = Math.max(1, ...daily.map((d) => Math.max(d.added, d.closed)));
  const statusCount = (status: string) => byStatus.find((s) => s.status === status)?.sources ?? 0;

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <h1 className="font-display text-[26px] font-semibold leading-tight">Health</h1>

      {drop.alarm ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-card border border-danger bg-danger-soft px-5 py-4 text-danger"
        >
          <AlertIcon />
          <div>
            <p className="text-base font-semibold">
              Open jobs dropped {Math.round(drop.fraction * 100)}% since yesterday
            </p>
            <p className="text-[15px]">
              {n(totals.openJobsYesterday)} were open 24 hours ago, {n(totals.openJobs)} are open
              now. A drop this size usually means an adapter broke, not that hiring stopped. Check
              the failing sources below.
            </p>
          </div>
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="Open jobs"
          value={n(totals.openJobs)}
          note={`${n(totals.openJobsYesterday)} a day ago`}
        />
        <Stat label="All jobs ever seen" value={n(totals.totalJobs)} />
        <Stat label="Companies" value={n(totals.companies)} />
        <Stat label="Sources" value={n(totals.sources)} />
        <Stat label="Sources active" value={n(statusCount('active'))} />
        <Stat label="Sources failing" value={n(statusCount('failing'))} />
        <Stat label="Sources dead" value={n(statusCount('dead'))} />
        <Stat
          label="Fetch runs, last 24 hours"
          value={n(totals.runsLastDay)}
          note={`${n(totals.failedRunsLastDay)} failed · last run ${
            totals.lastRunAt ? agoLong(totals.lastRunAt, now) : 'never'
          }`}
        />
      </dl>

      <section aria-labelledby="daily-title" className="card flex flex-col gap-3 p-5">
        <h2 id="daily-title" className="text-[17px] font-semibold">
          Jobs added and closed per day, last 14 days
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="text-left text-muted">
                <th scope="col" className="py-2 pr-3 font-medium">
                  Day (UTC)
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">
                  Added
                </th>
                <th scope="col" className="w-[30%] py-2 pr-3 font-medium">
                  <span className="sr-only">Added, as a bar</span>
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">
                  Closed
                </th>
                <th scope="col" className="w-[30%] py-2 font-medium">
                  <span className="sr-only">Closed, as a bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {daily.map((day) => (
                <tr key={day.day} className="border-t border-line">
                  <th scope="row" className="py-2 pr-3 text-left font-medium">
                    {day.day}
                  </th>
                  <td className="py-2 pr-3 text-right tabular-nums">{n(day.added)}</td>
                  <td className="py-2 pr-3" aria-hidden="true">
                    <div
                      className="h-2.5 rounded-sm bg-accent"
                      style={{ width: `${(day.added / peak) * 100}%` }}
                    />
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{n(day.closed)}</td>
                  <td className="py-2" aria-hidden="true">
                    <div
                      className="h-2.5 rounded-sm bg-slate-500"
                      style={{ width: `${(day.closed / peak) * 100}%` }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="failing-title" className="card flex flex-col gap-3 p-5">
        <h2 id="failing-title" className="text-[17px] font-semibold">
          Sources failing longest
        </h2>
        {failing.length === 0 ? (
          <p className="text-[15px] text-ink-3">Every source fetched cleanly on its last run.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Source
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Status
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Failures in a row
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Last success
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Last error
                  </th>
                </tr>
              </thead>
              <tbody>
                {failing.map((source) => (
                  <tr key={source.id} className="border-t border-line align-top">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">
                      {providerLabel(source.provider)}
                      <span className="block break-all font-normal text-muted">
                        {source.slug ?? source.url ?? 'no slug'}
                        {source.companyName ? ` · ${source.companyName}` : ''}
                      </span>
                    </th>
                    <td className="py-2 pr-3">
                      <span
                        className={`chip !py-0.5 text-xs font-semibold ${source.status === 'active' ? '' : 'chip-yc'}`}
                      >
                        {source.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {source.consecutiveFailures}
                    </td>
                    <td className="py-2 pr-3">
                      {source.lastSuccessAt ? formatDate(source.lastSuccessAt) : 'Never'}
                    </td>
                    <td className="max-w-[360px] break-words py-2 text-ink-3">
                      {source.lastError ? source.lastError.slice(0, 300) : 'No error recorded'}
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
