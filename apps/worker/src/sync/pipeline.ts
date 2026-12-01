// One sync run handles one source: fetch its full list of open jobs, compare with the
// database, and write only the differences (docs/GUIDE.md "Fetch and sync pipeline").
//
// The rules that prevent the common disasters, all enforced here:
//   1. A failed fetch never closes jobs. Only a successful, validated response can.
//   2. Empty-feed guard: 20+ open jobs and an empty feed is an error; jobs close only after
//      two empty runs in a row.
//   3. Failing sources back off: 3 failures -> `failing`, fetched daily; 14 days of 404 ->
//      `dead`, and the company is queued for re-detection.
//   4. Adaptive schedule: changed in the last 3 days -> every 6 hours, otherwise every 24.
//   5. A closed job that reappears is reopened, never duplicated.
import { and, eq, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import pLimit from 'p-limit';
import { httpStatusOf, type RawJob, type SourceAdapter } from '@branchroles/adapters';
import { CrawlStopError, CustomGiveUpError, SourceNotModified } from '@branchroles/crawler';
import {
  companies,
  contacts,
  fetchRuns,
  jobs,
  sources,
  type NewJob,
  type Source,
} from '@branchroles/db';
import {
  companyDomainFromUrl,
  dedupeKey,
  publicId,
  slugify,
  sourceRank,
  type NormalizedJob,
  type ParsedLocation,
} from '@branchroles/normalizer';
import { writeJobLocationsBatch, type JobLocationsInput } from './geocode';
import {
  EMPTY_GUARD_MIN_OPEN,
  EMPTY_RUNS_TO_CLOSE,
  FAILING_AFTER,
  isDeadAfter404,
  nextFetchAfterFailure,
  nextFetchAfterSuccess,
  statusAfterFailure,
} from './schedule';
import type { DbLike, SourceOutcome, SyncDeps, SyncSummary, Tx } from './types';

export const SYNC_CONCURRENCY = 10;

/** Rows per multi-row insert, and ids per batched update. */
const INSERT_CHUNK = 50;
const ID_CHUNK = 1000;

/** How long a job-board job stays open after it was last seen in the board's feed. */
export const BOARD_STALE_MS = 30 * 24 * 60 * 60 * 1000;

/** Job boards' own domains: never a company's domain, whatever the feed says. */
const BOARD_HOSTS = new Set([
  'remoteok.com',
  'remoteok.io',
  'jobicy.com',
  'arbeitnow.com',
  'weworkremotely.com',
  'ycombinator.com',
  'news.ycombinator.com',
]);

interface ExistingJob {
  id: number;
  sourceJobId: string;
  contentHash: string;
  dedupeKey: string;
  closedAt: Date | null;
  lastSeenAt: Date;
}

interface CompanyRef {
  id: number;
  name: string;
  domain: string | null;
}

/** Selects sources that are due and syncs them, ten at a time. */
export async function runSync(
  deps: SyncDeps,
  options: { limit?: number; sourceId?: number; concurrency?: number; all?: boolean } = {},
): Promise<SyncSummary> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.db
    .select()
    .from(sources)
    .where(
      options.sourceId !== undefined
        ? eq(sources.id, options.sourceId)
        : options.all
          ? ne(sources.status, 'dead')
          : and(lte(sources.nextFetchAt, now), ne(sources.status, 'dead')),
    )
    .orderBy(sources.nextFetchAt)
    .limit(options.limit ?? 5000);

  const limit = pLimit(options.concurrency ?? SYNC_CONCURRENCY);
  const outcomes = await Promise.all(due.map((source) => limit(() => syncSource(deps, source))));

  const summary: SyncSummary = {
    sources: outcomes.length,
    ok: 0,
    notFound: 0,
    errors: 0,
    found: 0,
    added: 0,
    changed: 0,
    closed: 0,
    outcomes,
  };
  for (const o of outcomes) {
    if (o.status === 'ok') summary.ok += 1;
    else if (o.status === 'not_found') summary.notFound += 1;
    else summary.errors += 1;
    summary.found += o.found;
    summary.added += o.added;
    summary.changed += o.changed;
    summary.closed += o.closed;
  }
  return summary;
}

/** Syncs one source and always writes a fetch_runs row, whatever happens. */
export async function syncSource(deps: SyncDeps, source: Source): Promise<SourceOutcome> {
  const { db } = deps;
  const startedAt = deps.now?.() ?? new Date();
  const outcome: SourceOutcome = {
    sourceId: source.id,
    provider: source.provider,
    status: 'error',
    httpStatus: null,
    found: 0,
    added: 0,
    changed: 0,
    closed: 0,
    error: null,
  };

  try {
    const adapter = deps.registry.get(source.provider);
    if (!adapter) throw new Error(`No adapter for provider "${source.provider}"`);

    if (source.companyId !== null) {
      const [company] = await db
        .select({ optOut: companies.optOut })
        .from(companies)
        .where(eq(companies.id, source.companyId));
      if (company?.optOut) {
        // Removal request honoured: stop fetching and close what is open.
        await closeAllForOptOut(db, source, startedAt);
        outcome.status = 'ok';
        await recordRun(db, outcome, startedAt, deps.now?.() ?? new Date());
        return outcome;
      }
    }

    let raw: RawJob[] | null;
    try {
      raw = await adapter.fetch({ slug: source.slug, url: source.url });
    } catch (err) {
      if (err instanceof SourceNotModified) {
        // 304: nothing changed, so everything open is still open.
        await db
          .update(jobs)
          .set({ lastSeenAt: startedAt })
          .where(and(eq(jobs.sourceId, source.id), isNull(jobs.closedAt)));
        await markSuccess(db, source, startedAt, false);
        outcome.status = 'ok';
        outcome.httpStatus = 304;
        await recordRun(db, outcome, startedAt, deps.now?.() ?? new Date());
        return outcome;
      }
      // The ladder found nothing. Give up for good only on a page that never worked: one
      // that worked before may just have no openings today, so it backs off like any failure.
      if (err instanceof CustomGiveUpError && source.lastSuccessAt === null) {
        await db
          .update(sources)
          .set({ status: 'dead', deadReason: err.message.slice(0, 500) })
          .where(eq(sources.id, source.id));
      }
      throw err;
    }

    if (raw === null) {
      outcome.status = 'not_found';
      outcome.httpStatus = 404;
      await markNotFound(db, source, startedAt);
      await recordRun(db, outcome, startedAt, deps.now?.() ?? new Date());
      return outcome;
    }

    // Rule 2: a source that had 20+ open jobs and now returns none is suspicious.
    if (raw.length === 0) {
      const open = await countOpen(db, source.id);
      if (open >= EMPTY_GUARD_MIN_OPEN && source.emptyRuns + 1 < EMPTY_RUNS_TO_CLOSE) {
        await db
          .update(sources)
          .set({
            emptyRuns: source.emptyRuns + 1,
            nextFetchAt: nextFetchAfterFailure(startedAt, 0),
          })
          .where(eq(sources.id, source.id));
        outcome.error = `Empty feed for a source with ${open} open jobs; nothing closed, retrying next run`;
        outcome.httpStatus = 200;
        await recordRun(db, outcome, startedAt, deps.now?.() ?? new Date());
        return outcome;
      }
    }

    const normalized = await normalizeAll(deps, raw);
    const counts = await db.transaction((tx) =>
      applyFeed(tx, source, adapter, normalized, startedAt, deps.force === true),
    );
    outcome.found = raw.length;
    outcome.added = counts.added;
    outcome.changed = counts.changed;
    outcome.closed = counts.closed;
    outcome.status = 'ok';
    outcome.httpStatus = 200;
    await markSuccess(db, source, startedAt, counts.added + counts.changed + counts.closed > 0);
  } catch (err) {
    outcome.status = 'error';
    outcome.httpStatus = httpStatusOf(err);
    outcome.error = err instanceof Error ? err.message.slice(0, 1000) : String(err).slice(0, 1000);
    // Rule 1: a failed or unrecognised fetch never closes jobs. Only bookkeeping happens here.
    // A site that answered 403 or 429 told us to stop: try again the next day, not in 6 hours.
    const stopped = err instanceof CrawlStopError;
    await markFailure(db, source, startedAt, stopped).catch(() => undefined);
    deps.log?.(`source ${source.id} (${source.provider}): ${outcome.error}`);
  }

  await recordRun(db, outcome, startedAt, deps.now?.() ?? new Date()).catch(() => undefined);
  return outcome;
}

async function normalizeAll(
  deps: SyncDeps,
  raw: RawJob[],
): Promise<{ raw: RawJob; job: NormalizedJob }[]> {
  // The same id twice in one feed would violate (source_id, source_job_id): keep the first.
  const seen = new Set<string>();
  const out: { raw: RawJob; job: NormalizedJob }[] = [];
  for (const item of raw) {
    if (!item.sourceId || !item.title.trim() || seen.has(item.sourceId)) continue;
    seen.add(item.sourceId);
    out.push({ raw: item, job: await deps.normalize(item) });
  }
  return out;
}

/** Steps 5 and 6: upsert on (source_id, source_job_id), then close what left the feed. */
async function applyFeed(
  tx: Tx,
  source: Source,
  adapter: SourceAdapter,
  feed: { raw: RawJob; job: NormalizedJob }[],
  now: Date,
  force = false,
): Promise<{ added: number; changed: number; closed: number }> {
  const existingRows = await tx
    .select({
      id: jobs.id,
      sourceJobId: jobs.sourceJobId,
      contentHash: jobs.contentHash,
      dedupeKey: jobs.dedupeKey,
      closedAt: jobs.closedAt,
      lastSeenAt: jobs.lastSeenAt,
    })
    .from(jobs)
    .where(eq(jobs.sourceId, source.id));
  const existing = new Map<string, ExistingJob>(existingRows.map((r) => [r.sourceJobId, r]));

  const sourceCompany = source.companyId === null ? null : await loadCompany(tx, source.companyId);
  const attribution = source.attribution ?? adapter.attribution;
  const touchedKeys = new Set<string>();
  const inFeed = new Set<string>();
  let changed = 0;
  const inserts: { row: NewJob; locations: ParsedLocation[] }[] = [];
  const updatedLocations: JobLocationsInput[] = [];
  const unchangedIds: number[] = [];
  const reopenIds: number[] = [];
  const postingContacts = new Map<string, { companyId: number; email: string }>();

  for (const { raw, job } of feed) {
    const company = sourceCompany ?? (await resolveBoardCompany(tx, raw));
    if (!company) continue; // a board job that names no employer cannot be listed
    inFeed.add(raw.sourceId);

    const key = dedupeKey({
      companyDomain: company.domain,
      companyName: company.name,
      title: job.title,
      primaryCountry: job.countries[0] ?? null,
    });
    const fields = {
      companyId: company.id,
      title: job.title,
      descriptionHtml: job.descriptionHtml,
      descriptionText: job.descriptionText,
      locationText: job.locationText,
      countries: job.countries,
      remoteScope: job.remoteScope,
      category: job.category,
      seniority: job.seniority,
      employmentType: job.employmentType,
      department: job.department,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      salaryCurrency: job.salaryCurrency,
      salaryPeriod: job.salaryPeriod,
      salaryText: job.salaryText,
      // A company's own name is not a skill: Figma's postings all mention Figma.
      techTags: job.techTags.filter((tag) => tag.toLowerCase() !== company.name.toLowerCase()),
      visaSponsorship: job.visaSponsorship,
      countryLimit: job.countryLimit,
      limitEvidence: job.limitEvidence,
      minYears: job.minYears,
      maxYears: job.maxYears,
      applyUrl: raw.applyUrl,
      attribution,
      contentHash: job.contentHash,
      dedupeKey: key,
      postedAt: raw.postedAt ? new Date(raw.postedAt) : null,
      lastSeenAt: now,
    };

    const previous = existing.get(raw.sourceId);
    if (!previous) {
      inserts.push({
        row: {
          ...fields,
          publicId: publicId(source.id, raw.sourceId),
          sourceId: source.id,
          sourceJobId: raw.sourceId,
          firstSeenAt: now,
        },
        locations: job.locations,
      });
      touchedKeys.add(key);
    } else if (force || previous.contentHash !== job.contentHash || previous.dedupeKey !== key) {
      // Rewritten in full; a closed job is reopened at the same time (rule 5).
      await tx
        .update(jobs)
        .set({ ...fields, closedAt: null })
        .where(eq(jobs.id, previous.id));
      updatedLocations.push({ jobId: previous.id, locations: job.locations });
      changed += 1;
      touchedKeys.add(key);
      touchedKeys.add(previous.dedupeKey);
    } else if (previous.closedAt !== null) {
      reopenIds.push(previous.id); // rule 5: reopen, do not duplicate
      changed += 1;
      touchedKeys.add(key);
    } else {
      unchangedIds.push(previous.id); // hash same: only last_seen_at moves
    }

    for (const email of job.contactEmails.slice(0, 5)) {
      postingContacts.set(`${company.id}|${email.toLowerCase()}`, {
        companyId: company.id,
        email: email.toLowerCase(),
      });
    }
  }

  // Everything below is written in batches: against a hosted database every statement is a
  // network round trip, and one per job makes a first sync take minutes per source.
  for (let i = 0; i < inserts.length; i += INSERT_CHUNK) {
    const chunk = inserts.slice(i, i + INSERT_CHUNK);
    const created = await tx
      .insert(jobs)
      .values(chunk.map((item) => item.row))
      .returning({ id: jobs.id, sourceJobId: jobs.sourceJobId });
    if (created.length !== chunk.length) throw new Error('insert returned fewer rows than sent');
    const idBySourceJobId = new Map(created.map((row) => [row.sourceJobId, row.id]));
    await writeJobLocationsBatch(
      tx,
      chunk.map((item) => {
        const jobId = idBySourceJobId.get(item.row.sourceJobId);
        if (jobId === undefined) throw new Error('inserted job id not returned');
        return { jobId, locations: item.locations };
      }),
      false,
    );
  }
  const added = inserts.length;
  await writeJobLocationsBatch(tx, updatedLocations, true);

  for (let i = 0; i < unchangedIds.length; i += ID_CHUNK) {
    await tx
      .update(jobs)
      .set({ lastSeenAt: now })
      .where(inArray(jobs.id, unchangedIds.slice(i, i + ID_CHUNK)));
  }
  for (let i = 0; i < reopenIds.length; i += ID_CHUNK) {
    await tx
      .update(jobs)
      .set({ lastSeenAt: now, closedAt: null })
      .where(inArray(jobs.id, reopenIds.slice(i, i + ID_CHUNK)));
  }
  await storePostingContacts(tx, [...postingContacts.values()]);

  // Step 6: any open job from this source that was not in the feed is closed.
  // A job board's feed is a window onto its newest jobs, not the full list: a job that
  // scrolled out of it is not filled. Board jobs close once unseen for BOARD_STALE_MS instead.
  const staleBefore = now.getTime() - BOARD_STALE_MS;
  const toClose = existingRows.filter(
    (r) =>
      r.closedAt === null &&
      !inFeed.has(r.sourceJobId) &&
      (adapter.kind !== 'board' || r.lastSeenAt.getTime() <= staleBefore),
  );
  if (toClose.length > 0) {
    await tx
      .update(jobs)
      .set({ closedAt: now })
      .where(
        inArray(
          jobs.id,
          toClose.map((r) => r.id),
        ),
      );
    for (const r of toClose) touchedKeys.add(r.dedupeKey);
  }

  await recomputeCanonical(tx, [...touchedKeys]);
  return { added, changed, closed: toClose.length };
}

async function loadCompany(db: DbLike, id: number): Promise<CompanyRef> {
  const [row] = await db
    .select({ id: companies.id, name: companies.name, domain: companies.domain })
    .from(companies)
    .where(eq(companies.id, id));
  if (!row) throw new Error(`Company ${id} not found`);
  return row;
}

/**
 * Board jobs carry only a company name and sometimes a website. Match by domain, then by
 * name; create a company only when nothing matches. Opted-out companies yield null.
 */
async function resolveBoardCompany(tx: Tx, raw: RawJob): Promise<CompanyRef | null> {
  const name = raw.company?.name?.trim();
  if (!name) return null;
  let domain = companyDomainFromUrl(raw.company?.website ?? null);
  if (domain && BOARD_HOSTS.has(domain)) domain = null;

  const select = {
    id: companies.id,
    name: companies.name,
    domain: companies.domain,
    optOut: companies.optOut,
  };
  if (domain) {
    const [byDomain] = await tx.select(select).from(companies).where(eq(companies.domain, domain));
    if (byDomain) return byDomain.optOut ? null : byDomain;
  }
  const [byName] = await tx
    .select(select)
    .from(companies)
    .where(sql`lower(${companies.name}) = ${name.toLowerCase()}`)
    .orderBy(companies.id)
    .limit(1);
  if (byName) return byName.optOut ? null : byName;

  const base = slugify(name) || 'company';
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const [created] = await tx
      .insert(companies)
      .values({
        name,
        slug,
        domain,
        website: raw.company?.website ?? null,
        logoUrl: raw.company?.logoUrl ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: companies.id, name: companies.name, domain: companies.domain });
    if (created) return created;
    // The slug was taken, or the domain appeared meanwhile: re-check the domain, then try the next slug.
    if (domain) {
      const [again] = await tx.select(select).from(companies).where(eq(companies.domain, domain));
      if (again) return again.optOut ? null : again;
    }
  }
  throw new Error(`Could not create a company row for "${name}"`);
}

/** Emails published in a posting go to the private contacts table, never onto a page. */
async function storePostingContacts(
  tx: Tx,
  rows: { companyId: number; email: string }[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    await tx
      .insert(contacts)
      .values(
        rows.slice(i, i + 500).map((row) => ({
          companyId: row.companyId,
          email: row.email,
          source: 'posting' as const,
          verified: true,
        })),
      )
      .onConflictDoNothing();
  }
}

/**
 * The same job arrives through a company's ATS and through job boards. Keep all rows, show
 * one: among open rows with the same dedupe_key the canonical is the best-ranked source
 * (company ATS, then custom careers page, then job board), oldest first on a tie.
 */
export async function recomputeCanonical(db: DbLike, keys: string[]): Promise<void> {
  // One statement per batch of keys: rank the open rows of each key and point every row but
  // the best at it. Rows that already hold the right value are left untouched.
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    await db.execute(sql`
      with ranked as (
        select j.id,
               first_value(j.id) over (
                 partition by j.dedupe_key
                 order by case s.kind
                            when 'ats' then ${sourceRank('ats')}
                            when 'custom' then ${sourceRank('custom')}
                            else ${sourceRank('board')}
                          end, j.id
               ) as best
        from jobs j join sources s on s.id = j.source_id
        where j.closed_at is null
          and j.dedupe_key in (${sql.join(
            chunk.map((key) => sql`${key}`),
            sql`, `,
          )})
      )
      update jobs
      set canonical_job_id = case when ranked.id = ranked.best then null else ranked.best end
      from ranked
      where jobs.id = ranked.id
        and jobs.canonical_job_id is distinct from
            (case when ranked.id = ranked.best then null else ranked.best end)`);
  }
}

async function countOpen(db: DbLike, sourceId: number): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from jobs where source_id = ${sourceId} and closed_at is null`,
  );
  return rows[0]?.n ?? 0;
}

async function markSuccess(
  db: DbLike,
  source: Source,
  now: Date,
  changedNow: boolean,
): Promise<void> {
  const lastChangedAt = changedNow ? now : source.lastChangedAt;
  await db
    .update(sources)
    .set({
      status: 'active',
      consecutiveFailures: 0,
      emptyRuns: 0,
      first404At: null,
      deadReason: null,
      lastSuccessAt: now,
      lastChangedAt,
      nextFetchAt: nextFetchAfterSuccess(now, lastChangedAt),
    })
    .where(eq(sources.id, source.id));
}

async function markFailure(db: DbLike, source: Source, now: Date, waitADay = false): Promise<void> {
  const failures = source.consecutiveFailures + 1;
  const [current] = await db
    .select({ status: sources.status })
    .from(sources)
    .where(eq(sources.id, source.id));
  if (current?.status === 'dead') return; // given up on purpose; do not resurrect
  await db
    .update(sources)
    .set({
      consecutiveFailures: failures,
      status: statusAfterFailure(failures),
      nextFetchAt: nextFetchAfterFailure(now, waitADay ? FAILING_AFTER : failures),
    })
    .where(eq(sources.id, source.id));
}

async function markNotFound(db: DbLike, source: Source, now: Date): Promise<void> {
  const failures = source.consecutiveFailures + 1;
  const first404At = source.first404At ?? now;
  if (isDeadAfter404(now, first404At)) {
    await db
      .update(sources)
      .set({
        status: 'dead',
        consecutiveFailures: failures,
        first404At,
        deadReason: 'Feed returned 404 for 14 days',
      })
      .where(eq(sources.id, source.id));
    if (source.companyId !== null) {
      // Companies change ATS often: queue this one for re-detection.
      await db.update(companies).set({ redetectAt: now }).where(eq(companies.id, source.companyId));
    }
    return;
  }
  await db
    .update(sources)
    .set({
      consecutiveFailures: failures,
      first404At,
      status: statusAfterFailure(failures),
      nextFetchAt: nextFetchAfterFailure(now, failures),
    })
    .where(eq(sources.id, source.id));
}

async function closeAllForOptOut(db: DbLike, source: Source, now: Date): Promise<void> {
  await db
    .update(jobs)
    .set({ closedAt: now })
    .where(and(eq(jobs.sourceId, source.id), isNull(jobs.closedAt)));
  await db
    .update(sources)
    .set({ status: 'dead', deadReason: 'Company opted out' })
    .where(eq(sources.id, source.id));
}

async function recordRun(
  db: DbLike,
  outcome: SourceOutcome,
  startedAt: Date,
  finishedAt: Date,
): Promise<void> {
  await db.insert(fetchRuns).values({
    sourceId: outcome.sourceId,
    startedAt,
    finishedAt,
    status: outcome.status,
    httpStatus: outcome.httpStatus,
    jobsFound: outcome.found,
    jobsNew: outcome.added,
    jobsChanged: outcome.changed,
    jobsClosed: outcome.closed,
    error: outcome.error,
  });
}
