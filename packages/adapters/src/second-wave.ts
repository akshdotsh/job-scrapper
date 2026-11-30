// Phase 7 sources: the remaining first-wave ATS platforms, second-wave ATS platforms and job
// boards. Each lives in its own file and is registered here.
import type { HttpClient } from './http';
import type { SourceAdapter } from './types';

export function createSecondWaveAdapters(_http: HttpClient): SourceAdapter[] {
  return [];
}
