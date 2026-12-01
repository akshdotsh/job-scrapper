'use client';

import Link from 'next/link';
import { pillUrl, type Params } from '@/lib/urls';
import { CitySearch } from './CitySearch';

/** City type-ahead for the graph's distance grouping: each result links to the graph from there. */
export function PickCity({ params }: { params: Params }) {
  return (
    <CitySearch
      inputId="explore-city"
      label="City"
      renderResult={(option) => (
        <Link
          href={pillUrl('/explore', params, {
            city: String(option.id),
            near: null,
            group: 'distance',
          })}
          className="flex min-h-11 w-full items-center rounded-lg px-2.5 text-[15px] text-ink hover:bg-chip"
        >
          {option.name}
          <span className="text-muted">
            {option.admin1 ? `, ${option.admin1}` : ''}, {option.country}
          </span>
        </Link>
      )}
    />
  );
}
