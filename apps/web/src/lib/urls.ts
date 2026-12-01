// URL builders. Pure and client-safe: the filter pills, the job links and the /out redirect
// all go through here.

export type Params = Record<string, string>;

/** Keys that describe a position inside one result list, not the search itself. */
const POSITION_KEYS = ['page', 'job'];

/**
 * The URL for the current search with some filters set (string) or cleared (null).
 * Every other filter is kept; `page` and `job` are dropped because they belong to the old list.
 */
export function pillUrl(
  basePath: string,
  current: Params,
  changes: Record<string, string | null | undefined> = {},
): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(current)) {
    if (POSITION_KEYS.includes(key) || value === '') continue;
    next.set(key, value);
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') next.delete(key);
    else next.set(key, value);
  }
  const query = next.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** The same search on another page of results, or with another job selected. */
export function positionUrl(
  basePath: string,
  current: Params,
  position: { page?: number; job?: string },
): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(current)) {
    if (POSITION_KEYS.includes(key) || value === '') continue;
    next.set(key, value);
  }
  if (position.page && position.page > 1) next.set('page', String(position.page));
  if (position.job) next.set('job', position.job);
  const query = next.toString();
  return query ? `${basePath}?${query}` : basePath;
}

export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

export function jobPath(job: { companySlug: string; title: string; publicId: string }): string {
  return `/job/${job.companySlug}/${slugify(job.title) || 'job'}-${job.publicId}`;
}

/** The public id is the part after the last hyphen of `{title-slug}-{public_id}`. */
export function publicIdFromSlug(slug: string): string | null {
  const id = slug.slice(slug.lastIndexOf('-') + 1);
  return /^[A-Za-z0-9_]{4,40}$/.test(id) ? id : null;
}

export function companyPath(slug: string): string {
  return `/company/${slug}`;
}

export function outPath(publicId: string): string {
  return `/out/${publicId}`;
}

/**
 * Where /out sends the visitor: the stored apply URL with utm_source=branchroles added.
 * Existing query strings and fragments are kept. Null when the stored URL is not http(s).
 */
export function buildOutUrl(applyUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(applyUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.searchParams.has('utm_source')) {
    url.searchParams.set('utm_source', 'branchroles');
  } else {
    // Appended by hand so the employer's own query string is passed through byte for byte.
    url.search = url.search ? `${url.search}&utm_source=branchroles` : '?utm_source=branchroles';
  }
  return url.toString();
}

/** A website the user typed, as an http(s) URL; null when it is anything else. */
export function parseWebsite(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname.includes('.') || url.username || url.password) return null;
  return url;
}

/** acme.com from https://www.acme.com/careers */
export function domainOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '');
}
