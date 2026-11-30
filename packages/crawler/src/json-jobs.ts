// Ladder step 4 (and saved endpoints): recognise a list of jobs inside an arbitrary JSON body.
// There is no schema to validate against, so this is a heuristic that prefers to say "no".
import { joinLocations, remoteHintFrom, toIso, type RawJob } from '@branchroles/adapters';
import { z } from 'zod';
import { absoluteHttps } from './urls';

const record = z.record(z.string(), z.unknown());
type Item = z.infer<typeof record>;

// `name` and `text` are weak: plenty of non-job lists (offices, nav links) have them too.
const STRONG_TITLE_KEYS = ['title', 'jobTitle', 'job_title', 'position', 'positionTitle'];
const WEAK_TITLE_KEYS = ['name', 'text'];
const URL_KEYS = [
  'url',
  'absolute_url',
  'absoluteUrl',
  'jobUrl',
  'job_url',
  'hostedUrl',
  'hosted_url',
  'applyUrl',
  'apply_url',
  'applicationUrl',
  'canonicalUrl',
  'canonical_url',
  'permalink',
  'link',
  'href',
  'externalUrl',
  'external_url',
];
const ID_KEYS = [
  'id',
  'jobId',
  'job_id',
  'reqId',
  'req_id',
  'requisitionId',
  'requisition_id',
  'uuid',
  'slug',
  'shortcode',
];
const LOCATION_KEYS = [
  'location',
  'locations',
  'locationName',
  'location_name',
  'city',
  'office',
  'offices',
];
const DESCRIPTION_KEYS = [
  'descriptionHtml',
  'description_html',
  'description',
  'content',
  'body',
  'summary',
];
const DEPARTMENT_KEYS = ['department', 'departmentName', 'team', 'category'];
const EMPLOYMENT_KEYS = ['employmentType', 'employment_type', 'commitment', 'workType'];
const POSTED_KEYS = [
  'postedAt',
  'posted_at',
  'publishedAt',
  'published_at',
  'datePosted',
  'date_posted',
  'createdAt',
  'created_at',
  'updatedAt',
  'updated_at',
];
const REMOTE_KEYS = ['remote', 'isRemote', 'is_remote'];

const MAX_DEPTH = 3;

function pickString(item: Item, keys: string[]): string | null {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** A string, or the name of an object like { name: 'Engineering' }. */
function label(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  const parsed = record.safeParse(value);
  if (!parsed.success) return null;
  const named = pickString(parsed.data, ['name', 'label', 'title', 'text']);
  if (named) return named;
  const parts = [parsed.data.city, parsed.data.state ?? parsed.data.region, parsed.data.country];
  return parts.filter((p): p is string => typeof p === 'string' && p !== '').join(', ') || null;
}

function pickLabel(item: Item, keys: string[]): string | null {
  for (const key of keys) {
    const value = item[key];
    const found = Array.isArray(value)
      ? joinLocations(value.map((entry) => label(entry)))
      : label(value);
    if (found) return found;
  }
  return null;
}

function pickId(item: Item): string | null {
  for (const key of ID_KEYS) {
    const value = item[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function pickDate(item: Item): string | null {
  for (const key of POSTED_KEYS) {
    const value = item[key];
    if (typeof value === 'string') return toIso(value);
    // Epoch seconds and epoch milliseconds are both common.
    if (typeof value === 'number') return toIso(value < 1e11 ? value * 1000 : value);
  }
  return null;
}

function looksLikeJob(item: Item): 'strong' | 'weak' | null {
  const hasMore = [...URL_KEYS, ...ID_KEYS, ...LOCATION_KEYS].some(
    (key) => item[key] !== undefined && item[key] !== null,
  );
  if (!hasMore) return null;
  if (pickString(item, STRONG_TITLE_KEYS)) return 'strong';
  return pickString(item, WEAK_TITLE_KEYS) ? 'weak' : null;
}

function toRawJob(item: Item, endpointUrl: string | undefined): RawJob | null {
  const title = pickString(item, [...STRONG_TITLE_KEYS, ...WEAK_TITLE_KEYS]);
  const applyUrl = absoluteHttps(pickString(item, URL_KEYS), endpointUrl);
  if (!title || !applyUrl) return null;

  const locationText = pickLabel(item, LOCATION_KEYS) ?? '';
  const remote = REMOTE_KEYS.map((key) => item[key]).find((v) => typeof v === 'boolean');
  return {
    sourceId: pickId(item) ?? applyUrl,
    title,
    descriptionHtml: pickString(item, DESCRIPTION_KEYS) ?? '',
    locationText,
    remoteHint: typeof remote === 'boolean' ? remote : remoteHintFrom(locationText, title),
    department: pickLabel(item, DEPARTMENT_KEYS),
    employmentType: pickString(item, EMPLOYMENT_KEYS),
    salaryText: pickString(item, ['salary', 'salaryText', 'compensation', 'salaryRange']),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    applyUrl,
    postedAt: pickDate(item),
  };
}

interface Candidate {
  strong: boolean;
  jobs: RawJob[];
}

function consider(array: unknown[], endpointUrl: string | undefined): Candidate | null {
  const items = array.flatMap((entry) => {
    const parsed = record.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  const verdicts = items.map(looksLikeJob);
  const matching = verdicts.filter((v) => v !== null).length;
  // A jobs list is uniform: most of its entries look like jobs.
  if (matching === 0 || matching * 2 < array.length) return null;

  const seen = new Set<string>();
  const jobs: RawJob[] = [];
  items.forEach((item, index) => {
    if (verdicts[index] === null) return;
    const job = toRawJob(item, endpointUrl);
    if (job && !seen.has(job.sourceId)) {
      seen.add(job.sourceId);
      jobs.push(job);
    }
  });
  if (jobs.length === 0) return null;
  return { strong: verdicts.some((v) => v === 'strong'), jobs };
}

function walk(
  node: unknown,
  depth: number,
  endpointUrl: string | undefined,
  out: Candidate[],
): void {
  if (Array.isArray(node)) {
    const candidate = consider(node, endpointUrl);
    if (candidate) out.push(candidate);
    if (depth >= MAX_DEPTH) return;
    for (const entry of node) {
      if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
        for (const value of Object.values(entry)) {
          if (Array.isArray(value)) walk(value, depth + 1, endpointUrl, out);
        }
      }
    }
    return;
  }
  if (typeof node !== 'object' || node === null || depth >= MAX_DEPTH) return;
  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) walk(value, depth + 1, endpointUrl, out);
  }
}

/**
 * The largest array (top level or nested up to three levels) whose items have a title-like
 * field plus a url, id or location, mapped to RawJob. Items without a title and a usable URL are
 * dropped. Null when nothing qualifies: callers must treat that as "not recognised", never as
 * "no jobs".
 */
export function findJobsInJson(body: unknown, endpointUrl?: string): RawJob[] | null {
  const candidates: Candidate[] = [];
  walk(body, 0, endpointUrl, candidates);
  let best: Candidate | null = null;
  for (const candidate of candidates) {
    if (
      !best ||
      (candidate.strong && !best.strong) ||
      (candidate.strong === best.strong && candidate.jobs.length > best.jobs.length)
    ) {
      best = candidate;
    }
  }
  return best ? best.jobs : null;
}
