import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getDb } from '@branchroles/db';
import { JobCard, JobRow, LogoTile } from '@/components/job-ui';
import { requireSession } from '@/lib/auth';
import { plural } from '@/lib/format';
import { getCompanyBySlug, getHiringTrend, getTechStack } from '@/lib/queries/company';
import { findJobs } from '@/lib/queries/rows';
import { jobPath, pillUrl } from '@/lib/urls';

type Params = Promise<{ slug: string }>;

const loadCompany = cache(async (slug: string) =>
  /^[a-z0-9-]{1,80}$/.test(slug) ? getCompanyBySlug(getDb(), slug) : null,
);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const company = await loadCompany(slug);
  if (!company) return { title: 'Company not found' };
  return {
    title: `${company.name} jobs`,
    alternates: { canonical: `/company/${company.slug}` },
  };
}

function weekLabel(weekStart: string): string {
  const date = new Date(`${weekStart}T00:00:00Z`);
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export default async function CompanyPage({ params }: { params: Params }) {
  const { slug } = await params;
  await requireSession(`/company/${slug}`);
  const company = await loadCompany(slug);
  if (!company) notFound();

  const db = getDb();
  const now = new Date();
  const [jobs, trend, stack] = await Promise.all([
    findJobs(db, { company: company.slug }, { limit: 200 }),
    getHiringTrend(db, company.id),
    getTechStack(db, company.id),
  ]);
  const peak = Math.max(1, ...trend.map((week) => week.jobs));
  const trendTotal = trend.reduce((sum, week) => sum + week.jobs, 0);

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <Link href="/companies" className="link self-start py-2 text-sm !font-medium">
        Back to companies
      </Link>

      <section className="card flex flex-col gap-4 p-5 md:p-7">
        <div className="flex flex-wrap items-center gap-4">
          <LogoTile name={company.name} size={64} />
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
            <h1 className="font-display text-[26px] font-semibold leading-[1.2] md:text-[32px]">
              {company.name}
            </h1>
            <p className="flex flex-wrap items-center gap-2 text-[15px] text-ink-3">
              <span>{plural(company.openRoles, 'open role')}</span>
              {company.ycBatch ? (
                <span className="chip chip-yc !py-1 text-sm font-medium">YC {company.ycBatch}</span>
              ) : null}
              {company.website && /^https?:\/\//i.test(company.website) ? (
                <a href={company.website} rel="noopener noreferrer" className="link">
                  {company.domain ?? 'Website'}
                </a>
              ) : null}
            </p>
          </div>
          <Link
            href={pillUrl('/explore', { company: company.slug, group: 'skill' })}
            className="btn btn-outline"
          >
            See roles as a graph
          </Link>
        </div>
        {company.description ? (
          <p className="max-w-[760px] whitespace-pre-line text-base leading-relaxed text-ink-2">
            {company.description}
          </p>
        ) : null}
      </section>

      <div className="flex flex-wrap items-start gap-5">
        <section
          aria-labelledby="roles-title"
          className="min-w-0 flex-[999_1_520px] md:overflow-hidden md:rounded-card md:border md:border-line md:bg-white"
        >
          <h2
            id="roles-title"
            className="pb-2.5 text-[17px] font-semibold md:border-b md:border-line md:px-[18px] md:py-4"
          >
            Open roles
          </h2>
          {jobs.length === 0 ? (
            <p className="card p-5 text-[15px] text-ink-3 md:rounded-none md:border-0">
              No open roles right now.
            </p>
          ) : (
            <ul className="flex flex-col gap-2.5 md:gap-0">
              {jobs.map((job) => (
                <li key={job.publicId}>
                  <JobRow job={job} now={now} selected={false} href={jobPath(job)} />
                  <JobCard job={job} now={now} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
          <section aria-labelledby="trend-title" className="card flex flex-col gap-3 p-[22px]">
            <h2 id="trend-title" className="text-base font-semibold">
              Hiring trend, last 90 days
            </h2>
            <p className="text-sm text-muted">{plural(trendTotal, 'job')} first seen, by week.</p>
            {/* The bars are decoration for the numbers in the table below them. */}
            <div aria-hidden="true" className="flex h-24 items-end gap-1">
              {trend.map((week) => (
                <div key={week.weekStart} className="flex h-full flex-1 items-end">
                  <div
                    className={`w-full rounded-t-[3px] ${week.jobs > 0 ? 'bg-accent' : 'bg-line'}`}
                    style={{
                      height: week.jobs > 0 ? `${Math.max(8, (week.jobs / peak) * 100)}%` : '2px',
                    }}
                  />
                </div>
              ))}
            </div>
            <details>
              <summary className="flex min-h-11 items-center text-sm font-semibold text-accent-dark">
                Show the numbers
              </summary>
              <table className="w-full text-sm">
                <caption className="sr-only">Jobs first seen per week</caption>
                <thead>
                  <tr className="text-left text-muted">
                    <th scope="col" className="py-1 font-medium">
                      Week of
                    </th>
                    <th scope="col" className="py-1 text-right font-medium">
                      Jobs
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {trend.map((week) => (
                    <tr key={week.weekStart} className="border-t border-line">
                      <td className="py-1">{weekLabel(week.weekStart)}</td>
                      <td className="py-1 text-right font-medium">{week.jobs}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          <section aria-labelledby="stack-title" className="card flex flex-col gap-3 p-[22px]">
            <h2 id="stack-title" className="text-base font-semibold">
              Tech stack
            </h2>
            {stack.length === 0 ? (
              <p className="text-sm text-muted">No tech tags in the open roles.</p>
            ) : (
              <ul className="flex flex-wrap gap-2 text-[13px] text-ink-3">
                {stack.map((row) => (
                  <li key={row.tag}>
                    <Link
                      href={pillUrl('/jobs', { company: company.slug, skill: row.tag })}
                      className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line-strong px-2.5 hover:bg-chip"
                    >
                      {row.tag}
                      <span className="font-semibold text-muted">{row.jobs}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </main>
  );
}
