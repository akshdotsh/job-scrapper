// One place that knows every source. The rest of the system asks for an adapter by the
// `provider` column of the sources table and never learns which ATS it is talking to.
import { createAshbyAdapter } from './ashby';
import { createGreenhouseAdapter } from './greenhouse';
import { createHttpClient, type HttpClient } from './http';
import { createLeverAdapter } from './lever';
import { createSecondWaveAdapters } from './second-wave';
import type { AtsAdapter, SourceAdapter, SourceRef } from './types';

/** Wraps a slug-only ATS adapter in the general SourceAdapter form. */
export function atsToSource(adapter: AtsAdapter): SourceAdapter {
  return {
    provider: adapter.ats,
    kind: 'ats',
    attribution: null,
    async fetch(ref) {
      if (!ref.slug) throw new Error(`${adapter.ats} source has no slug`);
      return adapter.fetchJobs(ref.slug);
    },
    detect(urlOrHtml) {
      const slug = adapter.detect(urlOrHtml);
      return slug ? { slug, url: null } : null;
    },
  };
}

export interface Registry {
  get(provider: string): SourceAdapter | undefined;
  all(): SourceAdapter[];
  /** Runs every adapter's detect() and returns the first hit, in build order. */
  detect(urlOrHtml: string): DetectedSource | null;
}

export interface DetectedSource extends SourceRef {
  provider: string;
}

export function createCoreAtsAdapters(http: HttpClient): AtsAdapter[] {
  return [createGreenhouseAdapter(http), createLeverAdapter(http), createAshbyAdapter(http)];
}

export function createRegistry(
  http: HttpClient = createHttpClient(),
  extra: SourceAdapter[] = [],
): Registry {
  const adapters: SourceAdapter[] = [
    ...createCoreAtsAdapters(http).map(atsToSource),
    ...createSecondWaveAdapters(http),
    ...extra,
  ];
  const byProvider = new Map(adapters.map((a) => [a.provider, a]));
  return {
    get: (provider) => byProvider.get(provider),
    all: () => [...byProvider.values()],
    detect(urlOrHtml) {
      for (const adapter of byProvider.values()) {
        const hit = adapter.detect?.(urlOrHtml);
        if (hit) return { provider: adapter.provider, ...hit };
      }
      return null;
    },
  };
}
