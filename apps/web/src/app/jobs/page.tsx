import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  JOBS_PAGE_SIZE,
  countJobs,
  filtersToParams,
  getCity,
  getDb,
  parseJobFilters,
} from '@branchroles/db';
import { FilterBar } from '@/components/FilterBar';
import { JobCard, JobPreview, JobRow, Pagination } from '@/components/job-ui';
import { saveSearch } from '@/lib/actions/jobs';
import { requireSession } from '@/lib/auth';
import {
  HIRES_FROM_COUNTRIES,
  SALARY_CURRENCIES,
  SALARY_PRESETS,
  buildPills,
  filterSummary,
  moreFilterCount,
  salaryFilterLabel,
  searchHeading,
} from '@/lib/filters';
import { categoryLabel, countryName, plural, providerLabel } from '@/lib/format';
import { getOpenJob } from '@/lib/queries/job';
import { findJobs } from '@/lib/queries/rows';
import { getActiveProviders, getCategoryCounts } from '@/lib/queries/site';
import { pillUrl, positionUrl, publicIdFromSlug, slugify } from '@/lib/urls';

export const metadata: Metadata = { title: 'Search jobs' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const BASE = '/jobs';

export default async function JobsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession(BASE);
  const raw = await searchParams;

  // The All filters form takes a company name; the filter itself is the company's slug.
  const company = first(raw.company);
  const filters = parseJobFilters({ ...raw, company: company ? slugify(company) : undefined });
  if (!filters.salaryMin) delete filters.currency;
  const params = filtersToParams(filters);
  const selectedId = publicIdFromSlug(first(raw.job) ?? '');

  // Forms submit empty fields and free text: settle on the one clean URL for this search.
  const cleanQuery = new URLSearchParams(params);
  if (selectedId) cleanQuery.set('job', selectedId);
  const givenQuery = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const v = first(value);
    if (v !== undefined) givenQuery.set(key, v);
  }
  cleanQuery.sort();
  givenQuery.sort();
  if (cleanQuery.toString() !== givenQuery.toString()) {
    const query = new URLSearchParams(params);
    if (selectedId) query.set('job', selectedId);
    redirect(query.size > 0 ? `${BASE}?${query.toString()}` : BASE);
  }

  const db = getDb();
  const now = new Date();
  const page = filters.page ?? 1;
  const [jobs, total, city, categories, providers] = await Promise.all([
    findJobs(db, filters),
    countJobs(db, filters),
    filters.city ? getCity(db, filters.city) : Promise.resolve(null),
    getCategoryCounts(db),
    getActiveProviders(db),
  ]);

  const chosen = selectedId ? await getOpenJob(db, selectedId) : null;
  const selected = chosen ?? (jobs[0] ? await getOpenJob(db, jobs[0].publicId) : null);
  if (selected) {
    // The detail query does not know the search origin; borrow the distance from the list.
    selected.distanceKm = jobs.find((j) => j.publicId === selected.publicId)?.distanceKm ?? null;
  }

  // `page` is a position, not a filter: the pills and forms start again from page one.
  const { page: _page, ...filterParams } = params;
  const pages = Math.max(1, Math.ceil(total / JOBS_PAGE_SIZE));
  const summary = filterSummary(filters, city?.name ?? null);
  const heading = searchHeading(filters, city?.name ?? null);
  const salaryCurrency = filters.currency ?? 'INR';

  return (
    <>
      <FilterBar
        basePath={BASE}
        params={filterParams}
        pills={buildPills(BASE, filters)}
        city={city}
        salary={{
          label: filters.salaryMin
            ? salaryFilterLabel(filters.salaryMin, filters.currency ?? 'USD')
            : null,
          min: filters.salaryMin ? String(filters.salaryMin) : '',
          currency: salaryCurrency,
          currencies: [...SALARY_CURRENCIES],
          presets: SALARY_PRESETS.map((preset) => ({
            label: preset.label,
            href: pillUrl(BASE, filterParams, { salary_min: String(preset.min), cur: 'INR' }),
            selected: filters.salaryMin === preset.min && salaryCurrency === 'INR',
          })),
          clearHref: pillUrl(BASE, filterParams, { salary_min: null, cur: null }),
        }}
        more={{
          count: moreFilterCount(filters),
          categories: categories
            .filter((c) => c.category !== null)
            .map((c) => ({
              value: c.category ?? '',
              label: `${categoryLabel(c.category)} (${c.jobs})`,
            })),
          providers: providers.map((p) => ({ value: p, label: providerLabel(p) })),
          countries: HIRES_FROM_COUNTRIES.map((code) => ({
            value: code,
            label: countryName(code),
          })),
          clearHref: pillUrl(BASE, filterParams, {
            company: null,
            category: null,
            source: null,
            hires_from: null,
            yc: null,
            visa: null,
            fresh: null,
            country: null,
          }),
        }}
        resetHref={filters.q ? pillUrl(BASE, { q: filters.q }) : BASE}
      />

      <main
        id="main"
        className="mx-auto flex w-full max-w-[1280px] flex-1 flex-wrap items-start gap-5 px-4 pb-8 pt-3 md:px-6 md:pt-5"
      >
        <section
          aria-label="Results"
          className="min-w-0 flex-[1_1_380px] md:overflow-hidden md:rounded-card md:border md:border-line md:bg-white"
        >
          <div className="flex flex-col gap-1 pb-2.5 md:border-b md:border-line md:px-[18px] md:py-4">
            <h1 className="text-[17px] font-semibold">{heading}</h1>
            <p className="text-sm text-muted">
              {plural(total, 'result')} ·{' '}
              {summary.length > 0 ? summary.join(', ') : 'no extra filters'}
            </p>
            <form action={saveSearch} className="mt-1">
              {Object.entries(filterParams).map(([key, value]) => (
                <input key={key} type="hidden" name={key} value={value} />
              ))}
              <button
                type="submit"
                className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-dark hover:text-accent-deep"
              >
                Save this search as an alert
              </button>
            </form>
          </div>

          {jobs.length === 0 ? (
            <div className="card flex flex-col items-start gap-3 p-5 md:rounded-none md:border-0">
              <h2 className="text-base font-semibold">No jobs match these filters</h2>
              <p className="text-[15px] text-ink-3">
                Try a wider distance, a different city, or remove a filter.
              </p>
              <Link href={BASE} className="btn btn-outline">
                Clear all filters
              </Link>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5 md:gap-0">
              {jobs.map((job) => (
                <li key={job.publicId}>
                  <JobRow
                    job={job}
                    now={now}
                    selected={selected?.publicId === job.publicId}
                    href={positionUrl(BASE, params, { page, job: job.publicId })}
                  />
                  <JobCard job={job} now={now} />
                </li>
              ))}
            </ul>
          )}

          <Pagination
            page={page}
            pages={pages}
            hrefFor={(p) => positionUrl(BASE, params, { page: p })}
          />
        </section>

        {selected ? (
          <JobPreview job={selected} now={now} exploreHref={pillUrl('/explore', filterParams)} />
        ) : null}
      </main>
    </>
  );
}
