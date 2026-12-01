import type { Metadata } from 'next';
import Link from 'next/link';
import { getCity, getDb, parseJobFilters } from '@branchroles/db';
import { deleteSearch, setSearchChannel } from '@/lib/actions/jobs';
import { requireSession } from '@/lib/auth';
import { filterSummary, searchHeading } from '@/lib/filters';
import { agoLong, formatDate } from '@/lib/format';
import { listSavedSearches } from '@/lib/queries/site';
import { pillUrl } from '@/lib/urls';

export const metadata: Metadata = { title: 'Alerts' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AlertsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession('/alerts');
  const justSaved = (await searchParams).saved === '1';
  const db = getDb();
  const now = new Date();
  const searches = await listSavedSearches(db);
  const rows = await Promise.all(
    searches.map(async (search) => {
      const filters = parseJobFilters(search.query);
      const city = filters.city ? await getCity(db, filters.city) : null;
      return {
        ...search,
        heading: searchHeading(filters, city?.name ?? null),
        summary: filterSummary(filters, city?.name ?? null),
        runHref: pillUrl('/jobs', search.query),
      };
    }),
  );

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[960px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-[26px] font-semibold leading-tight">Alerts</h1>
        <p className="text-[15px] text-ink-3">
          Saved searches. After each sync the worker emails new matches for the ones set to email.
        </p>
      </div>

      {justSaved ? (
        <p
          role="status"
          className="rounded-card bg-accent-soft px-4 py-3 text-[15px] font-medium text-accent-dark"
        >
          Search saved. New matches will be emailed.
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="card flex flex-col items-start gap-3 p-5">
          <h2 className="text-base font-semibold">No saved searches yet</h2>
          <p className="text-[15px] text-ink-3">
            Run a search, then choose &ldquo;Save this search as an alert&rdquo; above the results.
          </p>
          <Link href="/jobs" className="btn btn-primary">
            Search jobs
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.id} className="card flex flex-col gap-3 p-5">
              <div className="flex flex-col gap-1">
                <h2 className="text-[17px] font-semibold">{row.name}</h2>
                <p className="text-sm text-ink-3">
                  {row.heading} ·{' '}
                  {row.summary.length > 0 ? row.summary.join(', ') : 'no extra filters'}
                </p>
                <p className="text-[13px] text-muted">
                  Saved {row.createdAt ? formatDate(row.createdAt) : ''}
                  {row.lastRunAt
                    ? ` · last checked ${agoLong(row.lastRunAt, now)}`
                    : ' · not checked yet'}
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2.5">
                <Link href={row.runHref} className="btn btn-primary">
                  Run now
                </Link>
                <form action={setSearchChannel} className="flex items-end gap-2">
                  <input type="hidden" name="id" value={row.id} />
                  <div>
                    <label htmlFor={`channel-${row.id}`} className="field-label">
                      Delivery
                    </label>
                    <select
                      id={`channel-${row.id}`}
                      name="channel"
                      defaultValue={row.channel}
                      className="field !w-auto"
                    >
                      <option value="email">Email</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                  <button type="submit" className="btn btn-plain">
                    Save
                  </button>
                </form>
                <form action={deleteSearch} className="ml-auto">
                  <input type="hidden" name="id" value={row.id} />
                  <button
                    type="submit"
                    className="btn btn-danger"
                    aria-label={`Delete alert ${row.name}`}
                  >
                    Delete
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
