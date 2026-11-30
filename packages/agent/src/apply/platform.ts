// Which ATS hosts an application page, and where on that ATS the form lives.
import type { Platform } from './types';

const HOSTS: Record<string, Platform> = {
  'boards.greenhouse.io': 'greenhouse',
  'job-boards.greenhouse.io': 'greenhouse',
  'boards.eu.greenhouse.io': 'greenhouse',
  'job-boards.eu.greenhouse.io': 'greenhouse',
  'jobs.lever.co': 'lever',
  'jobs.eu.lever.co': 'lever',
  'jobs.ashbyhq.com': 'ashby',
  'apply.workable.com': 'workable',
};

function parse(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
  } catch {
    return null;
  }
}

/** The platform an application URL belongs to, or null when the agent cannot fill it. */
export function detectPlatform(url: string): Platform | null {
  const parsed = parse(url);
  if (!parsed) return null;
  return HOSTS[parsed.hostname.toLowerCase()] ?? null;
}

function withPathSuffix(url: URL, segment: string, trailingSlash: boolean): string {
  const next = new URL(url.toString());
  next.hash = '';
  const path = next.pathname.replace(/\/+$/, '');
  const already = path.split('/').pop()?.toLowerCase() === segment;
  next.pathname = `${already ? path : `${path}/${segment}`}${trailingSlash ? '/' : ''}`;
  return next.toString();
}

/**
 * The URL of the application form for a posting URL (jobs.apply_url).
 * Greenhouse shows the form on the posting itself; Lever at `<posting>/apply`; Workable at
 * `<posting>/apply/`; Ashby on the posting's Application tab, `<posting>/application`.
 * Returns null for a URL on no supported platform.
 */
export function applicationFormUrl(applyUrl: string): string | null {
  const platform = detectPlatform(applyUrl);
  const parsed = parse(applyUrl);
  if (!platform || !parsed) return null;
  switch (platform) {
    case 'greenhouse':
      return parsed.toString();
    case 'lever':
      return withPathSuffix(parsed, 'apply', false);
    case 'ashby':
      return withPathSuffix(parsed, 'application', false);
    case 'workable':
      return withPathSuffix(parsed, 'apply', true);
  }
}
