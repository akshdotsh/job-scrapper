// For sources whose list has no description: one detail request per posting, one at a time.
// A list is returned whole or not at all, because the sync closes every job missing from it.

export interface DetailOptions {
  /** Most detail requests one fetch may make. A longer list fails loudly instead of truncating. */
  maxDetails?: number;
  /** Pause between detail requests to the same host. Tests set it to 0. */
  detailDelayMs?: number;
}

export const DEFAULT_MAX_DETAILS = 500;
/** CLAUDE.md crawler etiquette: 2 seconds between requests to one domain. */
export const POLITE_DELAY_MS = 2_000;

/** The source lists more postings than one fetch is allowed to open. Nothing was returned. */
export class DetailCapError extends Error {
  constructor(
    readonly provider: string,
    readonly count: number,
    readonly cap: number,
  ) {
    super(
      `${provider} lists ${count} postings, over the cap of ${cap} detail requests; nothing returned`,
    );
    this.name = 'DetailCapError';
  }
}

/** A page or posting the source itself pointed to answered 404. The fetch fails as a whole. */
export class IncompleteFeedError extends Error {
  constructor(
    readonly provider: string,
    readonly url: string,
  ) {
    super(`${provider} pointed to ${url} but it is missing; nothing returned`);
    this.name = 'IncompleteFeedError';
  }
}

export function assertUnderCap(provider: string, count: number, options: DetailOptions): void {
  const cap = options.maxDetails ?? DEFAULT_MAX_DETAILS;
  if (count > cap) throw new DetailCapError(provider, count, cap);
}

/** Turns the null that getJson/getText give for a 404 into a failure of the whole fetch. */
export function required<T>(provider: string, url: string, body: T | null): T {
  if (body === null) throw new IncompleteFeedError(provider, url);
  return body;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs `fetchOne` for every item in order. Any failure rejects the whole call. */
export async function mapDetails<T, R>(
  provider: string,
  items: T[],
  options: DetailOptions,
  defaultDelayMs: number,
  fetchOne: (item: T) => Promise<R>,
): Promise<R[]> {
  assertUnderCap(provider, items.length, options);
  const delayMs = options.detailDelayMs ?? defaultDelayMs;
  const out: R[] = [];
  for (const [index, item] of items.entries()) {
    if (index > 0 && delayMs > 0) await sleep(delayMs);
    out.push(await fetchOne(item));
  }
  return out;
}
