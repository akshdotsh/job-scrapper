// Text blocks that repeat in every Claude call. They go into `cachedContext`, so they must be
// byte-identical between calls: no dates, no ids, stable key order.
import { createHash } from 'node:crypto';
import type { Candidate, ProfileData } from './profile';

/** JSON with object keys sorted, so equal data always gives equal bytes. */
export function stableStringify(value: unknown, space?: number): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      return Object.fromEntries(entries.map(([k, child]) => [k, sort(child)]));
    }
    return v;
  };
  return JSON.stringify(sort(value), null, space);
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function profileBlock(candidate: Candidate): string {
  return (
    'CANDIDATE PROFILE. These are the only facts about the candidate that exist. ' +
    'Anything not written here is unknown and must not be stated or implied.\n' +
    stableStringify(candidate, 2)
  );
}

export function sampleEmailsBlock(samples: string[]): string {
  const kept = samples.map((s) => s.trim()).filter((s) => s !== '');
  if (kept.length === 0) return '';
  return (
    'EMAILS THE CANDIDATE WROTE AND LIKED. Use them for voice only (length, rhythm, how they ' +
    'open and close). Do not reuse their facts.\n' +
    kept.map((s, i) => `--- sample ${i + 1} ---\n${s}`).join('\n')
  );
}

/** Changes when the profile or the target rules change; sample emails do not affect scoring. */
export function scoringProfileHash(data: ProfileData): string {
  return sha256(stableStringify({ profile: data.profile, targets: data.targets }));
}

export function excerpt(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars)} ...`;
}

/** A way to report progress and skipped work. Never pass contact emails to it. */
export type Log = (message: string) => void;
export const defaultLog: Log = (message) => console.warn(message);
