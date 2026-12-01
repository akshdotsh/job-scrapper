import type { Metadata } from 'next';
import Link from 'next/link';
import { filtersToParams, getCity, getDb, parseJobFilters } from '@branchroles/db';
import { GraphExplorer } from '@/components/GraphExplorer';
import { PickCity } from '@/components/PickCity';
import { requireSession } from '@/lib/auth';
import { filterSummary } from '@/lib/filters';
import {
  GRAPH_GROUPS,
  GROUP_LABELS,
  getGraphLevel,
  getGraphRoot,
  hasOrigin,
  parseGraphGroup,
} from '@/lib/queries/graph';
import { pillUrl } from '@/lib/urls';

export const metadata: Metadata = { title: 'Explore graph' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ExplorePage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession('/explore');
  const raw = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const group = parseGraphGroup(one(raw.group));
  const filters = parseJobFilters(raw);
  delete filters.page;
  const params = filtersToParams(filters);

  const db = getDb();
  const city = filters.city ? await getCity(db, filters.city) : null;
  const needsOrigin = group === 'distance' && !hasOrigin(filters);
  const [root, level] = await Promise.all([
    getGraphRoot(db, filters, city?.name ?? null),
    needsOrigin ? Promise.resolve(null) : getGraphLevel(db, filters, { group }),
  ]);

  const active = [
    ...(city ? [city.name] : []),
    ...filterSummary(filters, city?.name ?? null).map(
      (part) => part.charAt(0).toUpperCase() + part.slice(1),
    ),
  ];
  const listHref = pillUrl('/jobs', params);
  const what = filters.q ? filters.q.charAt(0).toUpperCase() + filters.q.slice(1) : 'All';

  return (
    <>
      <div className="border-b border-line bg-white">
        <div className="flex items-center gap-2 overflow-x-auto px-4 py-2.5 md:flex-wrap md:px-6">
          <ul aria-label="Active filters" className="flex shrink-0 items-center gap-2 md:flex-wrap">
            {active.length === 0 ? (
              <li className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-pill-line px-3.5 text-sm font-semibold text-ink">
                No filters
              </li>
            ) : (
              active.map((label) => (
                <li
                  key={label}
                  className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-accent-dark bg-accent-dark px-3.5 text-sm font-semibold text-white"
                >
                  {label}
                </li>
              ))
            )}
          </ul>
          <Link
            href={listHref}
            className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap px-2 text-sm font-semibold text-accent-dark hover:text-accent-deep"
          >
            Change filters in list view
          </Link>
        </div>
      </div>

      <main id="main" className="flex w-full flex-1 flex-col gap-3 px-4 pb-6 pt-5 md:px-6">
        <p className="rounded-card border border-line bg-white px-4 py-3 text-[15px] text-ink-2 md:hidden">
          The graph needs room. On a phone the{' '}
          <Link href={listHref} className="link">
            list view
          </Link>{' '}
          shows the same jobs and is easier to use.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <h1 className="font-display text-[22px] font-semibold">
            {`${what} jobs, branched by ${GROUP_LABELS[group].toLowerCase()}`}
          </h1>
          <nav
            aria-label="Group by"
            className="flex gap-0.5 rounded-[10px] bg-line p-[3px] text-sm font-semibold"
          >
            {GRAPH_GROUPS.map((option) => (
              <Link
                key={option}
                href={pillUrl('/explore', params, { group: option === 'skill' ? null : option })}
                aria-current={option === group ? 'true' : undefined}
                className={`inline-flex min-h-11 items-center rounded-lg px-3.5 ${
                  option === group
                    ? 'bg-white text-ink shadow-[0_1px_2px_rgba(17,24,39,0.12)]'
                    : 'text-ink-3 hover:text-ink'
                }`}
              >
                {GROUP_LABELS[option]}
              </Link>
            ))}
          </nav>
        </div>

        {level ? (
          <GraphExplorer
            key={`${group}?${new URLSearchParams(params).toString()}`}
            params={params}
            group={group}
            root={root}
            level={level}
          />
        ) : (
          <div className="card flex max-w-[560px] flex-col gap-3 p-5">
            <h2 className="text-base font-semibold">Pick a city to branch by distance</h2>
            <p className="text-[15px] text-ink-3">
              Distance rings are measured from a city. Choose one here, or set your location in the{' '}
              <Link href={listHref} className="link">
                list view
              </Link>
              .
            </p>
            <PickCity params={params} />
          </div>
        )}
      </main>
    </>
  );
}
