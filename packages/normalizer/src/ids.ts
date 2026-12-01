// Hashes and URL pieces: content hash, dedupe key, public id, slugs, company domain.
import { createHash } from 'node:crypto';
import { parseLocation } from './location';
import type { DedupeInput } from './types';

const SEPARATOR = '\u001f';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ContentHashInput {
  title: string;
  descriptionText: string;
  locationText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryText: string | null;
}

/** sha256 of the fields a visitor reads. Stable across runs; changes when any of them do. */
export function contentHash(input: ContentHashInput): string {
  return sha256(
    [
      input.title,
      input.descriptionText,
      input.locationText ?? '',
      input.salaryMin ?? '',
      input.salaryMax ?? '',
      input.salaryCurrency ?? '',
      input.salaryPeriod ?? '',
      input.salaryText ?? '',
    ].join(SEPARATOR),
  );
}

const GENDER_MARKER =
  /\(?\b(?:[mfwdxhn]\s*\/\s*[mfwdxhn](?:\s*\/\s*[mfwdxhn*])?|all genders|gn|m\/w\/divers)\)?(?=\s|$|[),-])|\(\s*(?:all genders|gn|divers)\s*\)/gi;
const COMPANY_SUFFIX =
  /\b(?:inc|incorporated|llc|ltd|limited|gmbh|ag|corp|corporation|co|plc|pvt|private|sa|sas|bv|ab|oy|srl|pty)\b\.?/g;

function isLocationLike(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const parsed = parseLocation(t);
  if (parsed.unresolved) return false;
  return (
    parsed.locations.length > 0 ||
    parsed.hasRegion ||
    parsed.segments.some((s) => s.remote || s.hybrid || s.onsite || s.worldwide)
  );
}

/** "Senior Engineer (m/f/d) - Remote, Berlin" -> "senior engineer". */
export function normalizeTitleForDedupe(title: string): string {
  let t = title.replace(GENDER_MARKER, ' ').replace(/\(\s*\)/g, ' ');
  // Peel location and workplace suffixes off the end, one at a time.
  for (let i = 0; i < 4; i += 1) {
    t = t.replace(/[\s,\-–—|:/]+$/, '');
    const bracket = /\s*[([]([^()[\]]*)[)\]]$/.exec(t);
    if (bracket && isLocationLike(bracket[1] ?? '')) {
      t = t.slice(0, bracket.index);
      continue;
    }
    const cut = Math.max(
      t.lastIndexOf(' - '),
      t.lastIndexOf(' – '),
      t.lastIndexOf(' — '),
      t.lastIndexOf(' | '),
      t.lastIndexOf(', '),
    );
    if (cut > 0 && isLocationLike(t.slice(cut + 2))) {
      t = t.slice(0, cut);
      continue;
    }
    break;
  }
  return t
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/\bjr\b\.?/g, 'junior')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(COMPANY_SUFFIX, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Same job from two sources gets the same key; see GUIDE "Deduplication across sources". */
export function dedupeKey(input: DedupeInput): string {
  const domain = input.companyDomain
    ?.trim()
    .toLowerCase()
    .replace(/^www\./, '');
  const company = domain || normalizeCompanyName(input.companyName);
  const country = input.primaryCountry?.trim().toUpperCase() ?? '';
  return sha256([company, normalizeTitleForDedupe(input.title), country].join(SEPARATOR));
}

/** Which copy of a duplicated job is shown: company ATS, then careers page, then board. */
export function sourceRank(kind: 'ats' | 'custom' | 'board'): number {
  return kind === 'ats' ? 0 : kind === 'custom' ? 1 : 2;
}

/** Short, stable, URL-safe id for a job: 12 lower-case alphanumeric characters. */
export function publicId(sourceId: number, sourceJobId: string): string {
  const hex = sha256(`${sourceId}${SEPARATOR}${sourceJobId}`).slice(0, 20);
  return BigInt(`0x${hex}`).toString(36).padStart(12, '0').slice(-12);
}

const SLUG_FOLDS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ł: 'l',
  ı: 'i',
  þ: 'th',
};

/** URL slug: lower case, ASCII, hyphens, at most 80 characters. May be empty. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/c\+\+/g, 'cpp')
    .replace(/c#/g, 'csharp')
    .replace(/\.net\b/g, ' dotnet')
    .replace(/&/g, ' and ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßæœøđłıþ]/g, (c) => SLUG_FOLDS[c] ?? c)
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= 80) return slug;
  const cut = slug.slice(0, 80);
  if (slug[80] === '-') return cut;
  // Cut at a word boundary rather than mid-word.
  const lastHyphen = cut.lastIndexOf('-');
  return (lastHyphen >= 40 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/, '');
}

/** "https://www.Acme.com/careers" -> "acme.com". Null when there is no usable host. */
export function companyDomainFromUrl(url: string | null): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  if (/^(?:mailto|tel|javascript|data):/i.test(trimmed)) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
      .hostname;
  } catch {
    return null;
  }
  host = host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\d?\./, '');
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(host) ? host : null;
}
