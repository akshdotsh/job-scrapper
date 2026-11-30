// Lives apart from the registry so second-wave.ts can wrap adapters without importing it back.
import type { AtsAdapter, SourceAdapter } from './types';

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
