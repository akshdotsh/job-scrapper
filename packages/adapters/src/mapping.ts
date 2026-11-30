// Value mapping shared by the Phase 7 adapters.
import type { SalaryPeriod, WorkplaceType } from './types';

/** 'year', 'YEAR', 'yearly', 'per hour' and the like. */
export function periodFrom(value: string | null | undefined): SalaryPeriod | null {
  const v = value?.toLowerCase() ?? '';
  if (v.includes('year') || v.includes('annual')) return 'year';
  if (v.includes('month')) return 'month';
  if (v.includes('week')) return 'week';
  if (v.includes('day') || v.includes('daily')) return 'day';
  if (v.includes('hour')) return 'hour';
  return null;
}

/** 'remote', 'ON_SITE', 'Hybrid', 'fully remote'. Null for anything else. */
export function workplaceFrom(value: string | null | undefined): WorkplaceType | null {
  const v = value?.toLowerCase().replace(/[^a-z]/g, '') ?? '';
  if (v === 'remote' || v === 'fullyremote') return 'remote';
  if (v === 'hybrid') return 'hybrid';
  if (v === 'onsite' || v === 'inoffice') return 'onsite';
  return null;
}

/** A finite number from a number or a numeric string ("85000", "110000.00"); null otherwise. */
export function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A slug used as a subdomain must be one DNS label; anything else cannot be a real account. */
export function isHostLabel(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(slug);
}

/** "Vienna, , Austria" -> "Vienna, Austria". */
export function joinPlace(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(', ');
}
