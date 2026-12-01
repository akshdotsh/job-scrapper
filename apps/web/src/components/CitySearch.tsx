'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface CityOption {
  id: number;
  name: string;
  country: string;
  admin1: string | null;
}

interface CitySearchProps {
  inputId: string;
  label: string;
  autoFocus?: boolean;
  /** Draws one suggestion: a link in the filter bar, a button on the profile form. */
  renderResult: (option: CityOption, clear: () => void) => ReactNode;
}

function isCityList(value: unknown): value is { cities: CityOption[] } {
  if (!value || typeof value !== 'object') return false;
  const cities = (value as { cities?: unknown }).cities;
  return (
    Array.isArray(cities) &&
    cities.every(
      (c) =>
        c !== null &&
        typeof c === 'object' &&
        typeof (c as CityOption).id === 'number' &&
        typeof (c as CityOption).name === 'string' &&
        typeof (c as CityOption).country === 'string',
    )
  );
}

/** City type-ahead backed by GET /api/cities?q=. */
export function CitySearch({ inputId, label, autoFocus, renderResult }: CitySearchProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CityOption[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) {
      setResults([]);
      setState('idle');
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setState('loading');
      fetch(`/api/cities?q=${encodeURIComponent(needle)}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error('failed'))))
        .then((body: unknown) => {
          setResults(isCityList(body) ? body.cities : []);
          setState('done');
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          setResults([]);
          setState('error');
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const clear = () => {
    setQuery('');
    setResults([]);
    setState('idle');
  };

  const status =
    state === 'error'
      ? 'Cities could not be loaded.'
      : state === 'done' && results.length === 0
        ? 'No city matches that.'
        : state === 'done'
          ? `${results.length} ${results.length === 1 ? 'city' : 'cities'} found.`
          : query.trim().length === 1
            ? 'Type at least two letters.'
            : '';

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="field-label px-1.5">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // A stray Enter must not submit the form the picker sits in.
          if (event.key === 'Enter') event.preventDefault();
        }}
        autoComplete="off"
        spellCheck={false}
        placeholder="Start typing, e.g. Ben"
        data-autofocus={autoFocus ? '' : undefined}
        aria-describedby={`${inputId}-status`}
        className="field"
      />
      <p
        id={`${inputId}-status`}
        role="status"
        className={`px-1.5 text-[13px] text-muted ${status ? '' : 'sr-only'}`}
      >
        {status}
      </p>
      {results.length > 0 ? (
        <ul ref={list} className="flex flex-col gap-0.5">
          {results.map((option) => (
            <li key={option.id}>{renderResult(option, clear)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
