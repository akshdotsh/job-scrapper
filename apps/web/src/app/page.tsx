import Form from 'next/form';
import Link from 'next/link';
import { countJobs, getDb } from '@branchroles/db';
import { JobCard, JobRow } from '@/components/job-ui';
import { SearchIcon } from '@/components/icons';
import { requireSession } from '@/lib/auth';
import { categoryLabel, plural } from '@/lib/format';
import { findJobs } from '@/lib/queries/rows';
import { getCategoryCounts } from '@/lib/queries/site';
import { jobPath, pillUrl } from '@/lib/urls';

const TOP_FILTERS: { label: string; params: Record<string, string> }[] = [
  { label: 'Remote', params: { remote: 'remote' } },
  { label: 'Hires from India', params: { hires_from: 'IN' } },
  { label: 'Past week', params: { posted: 'week' } },
  { label: 'YC only', params: { yc: '1' } },
  { label: 'Entry level', params: { level: 'entry' } },
  { label: 'Visa sponsorship', params: { visa: '1' } },
  { label: 'Hide jobs open 60+ days', params: { fresh: '1' } },
];

export default async function HomePage() {
  await requireSession();
  const db = getDb();
  const now = new Date();
  const [total, newest, categories] = await Promise.all([
    countJobs(db, {}),
    findJobs(db, {}, { limit: 10 }),
    getCategoryCounts(db),
  ]);

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 pb-10 pt-6 md:px-6 md:pt-10"
    >
      <section aria-labelledby="home-title" className="card flex flex-col gap-5 p-5 md:p-8">
        <div className="flex flex-col gap-2">
          <h1
            id="home-title"
            className="font-display text-[28px] font-semibold leading-[1.15] md:text-[36px]"
          >
            {plural(total, 'open job')} from company careers pages
          </h1>
          <p className="max-w-[640px] text-base text-ink-3">
            Every listing links to the original posting. Search by role or skill, then narrow by
            city, distance, salary and experience.
          </p>
        </div>
        <Form action="/jobs" role="search" className="flex flex-wrap gap-2.5">
          <label className="flex min-w-0 flex-[1_1_280px] items-center gap-2 rounded-lg bg-chip px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
            <span className="text-muted">
              <SearchIcon />
            </span>
            <span className="sr-only">Role or skill</span>
            <input
              type="search"
              name="q"
              placeholder="Role or skill, for example backend engineer"
              autoComplete="off"
              className="min-w-0 flex-auto border-0 bg-transparent py-3.5 text-base text-ink outline-none placeholder:text-slate-500"
            />
          </label>
          <button type="submit" className="btn btn-primary !px-7 !text-base">
            Search
          </button>
        </Form>
        <ul
          aria-label="Top filters"
          className="-mx-5 flex gap-2 overflow-x-auto px-5 md:mx-0 md:flex-wrap md:px-0"
        >
          {TOP_FILTERS.map((filter) => (
            <li key={filter.label} className="shrink-0">
              <Link
                href={pillUrl('/jobs', filter.params)}
                className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-pill-line bg-white px-3.5 text-sm font-semibold text-ink hover:bg-chip"
              >
                {filter.label}
              </Link>
            </li>
          ))}
          <li className="shrink-0">
            <Link
              href="/explore"
              className="inline-flex min-h-11 items-center whitespace-nowrap px-2 text-sm font-semibold text-accent-dark hover:text-accent-deep"
            >
              Explore as a graph
            </Link>
          </li>
        </ul>
      </section>

      <div className="flex flex-wrap items-start gap-5">
        <section
          aria-labelledby="newest-title"
          className="min-w-0 flex-[999_1_520px] md:overflow-hidden md:rounded-card md:border md:border-line md:bg-white"
        >
          <div className="flex items-center justify-between gap-3 pb-2.5 md:border-b md:border-line md:px-[18px] md:py-4">
            <h2 id="newest-title" className="text-[17px] font-semibold">
              Newest jobs
            </h2>
            <Link href="/jobs" className="link inline-flex min-h-11 items-center text-sm">
              See all jobs
            </Link>
          </div>
          {newest.length === 0 ? (
            <p className="card p-5 text-[15px] text-ink-3 md:rounded-none md:border-0">
              No jobs have been collected yet. Add a company, then run the worker&apos;s sync.
            </p>
          ) : (
            <ul className="flex flex-col gap-2.5 md:gap-0">
              {newest.map((job) => (
                <li key={job.publicId}>
                  <JobRow job={job} now={now} selected={false} href={jobPath(job)} />
                  <JobCard job={job} now={now} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="categories-title"
          className="card flex min-w-0 flex-[1_1_280px] flex-col gap-3 p-[22px]"
        >
          <h2 id="categories-title" className="text-base font-semibold">
            Jobs by category
          </h2>
          {categories.length === 0 ? (
            <p className="text-sm text-muted">Nothing to count yet.</p>
          ) : (
            <ul className="flex flex-col">
              {categories.map((row) => {
                const content = (
                  <>
                    <span className="text-[15px] text-ink">{categoryLabel(row.category)}</span>
                    <span className="text-sm font-semibold text-muted">
                      {row.jobs.toLocaleString('en-US')}
                    </span>
                  </>
                );
                const className = 'flex min-h-11 items-center justify-between gap-3 py-1';
                return (
                  <li
                    key={row.category ?? 'other'}
                    className="border-t border-line first:border-t-0"
                  >
                    {row.category ? (
                      <Link
                        href={pillUrl('/jobs', { category: row.category })}
                        className={`${className} hover:text-accent-dark`}
                      >
                        {content}
                      </Link>
                    ) : (
                      <span className={className}>{content}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
