// `pnpm worker discover` (docs/GUIDE.md "Company discovery"):
//   1. import companies from the community-run YC directory,
//   2. for each company without a source, look for an ATS on its homepage, /careers and /jobs,
//      falling back to slug probing,
//   3. confirm a detected slug by calling the feed,
//   4. insert the source.
// Resumable: every company checked is stamped, so a second run continues where the first stopped.
import { eq, sql } from 'drizzle-orm';
import pLimit from 'p-limit';
import { z } from 'zod';
import { getJson, parseFeed, type HttpClient, type Registry } from '@branchroles/adapters';
import { detectSourceForWebsite, type PoliteFetcher } from '@branchroles/crawler';
import { companies, sources, type Db } from '@branchroles/db';
import { companyDomainFromUrl, slugify } from '@branchroles/normalizer';

export const YC_COMPANIES_URL = 'https://yc-oss.github.io/api/companies/all.json';

const ycCompany = z.object({
  name: z.string(),
  slug: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  batch: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  isHiring: z.boolean().nullable().optional(),
  one_liner: z.string().nullable().optional(),
  small_logo_thumb_url: z.string().nullable().optional(),
});
const ycFeed = z.array(ycCompany);

const SEASONS: Record<string, string> = { winter: 'W', summer: 'S', fall: 'F', spring: 'X' };

/** 'Winter 2024' -> 'W24'. Already-short codes pass through; anything else is null. */
export function ycBatchCode(batch: string | null | undefined): string | null {
  if (!batch) return null;
  const short = batch.trim().match(/^([WSFX])(\d{2})$/i);
  if (short) return `${short[1]?.toUpperCase()}${short[2]}`;
  const long = batch.trim().match(/^(winter|summer|fall|spring)\s+(\d{4})$/i);
  if (!long) return null;
  return `${SEASONS[(long[1] ?? '').toLowerCase()]}${(long[2] ?? '').slice(2)}`;
}

export interface YcImportResult {
  seen: number;
  imported: number;
  updated: number;
  skipped: number;
}

/** Stores name, website domain and batch for every active YC company that has a website. */
export async function importYcCompanies(
  db: Db,
  http: HttpClient,
  url: string = YC_COMPANIES_URL,
): Promise<YcImportResult> {
  const data = await getJson(http, url);
  if (data === null) throw new Error(`YC company list not found at ${url}`);
  const list = parseFeed('yc-oss', ycFeed, data);
  const result: YcImportResult = { seen: list.length, imported: 0, updated: 0, skipped: 0 };

  for (const c of list) {
    const domain = companyDomainFromUrl(c.website ?? null);
    const batch = ycBatchCode(c.batch);
    if (!domain || c.status === 'Inactive' || !c.name.trim()) {
      result.skipped += 1;
      continue;
    }
    const [existing] = await db
      .select({ id: companies.id, ycBatch: companies.ycBatch, hiringHint: companies.hiringHint })
      .from(companies)
      .where(eq(companies.domain, domain));
    if (existing) {
      const hiring = c.isHiring === true;
      if (existing.ycBatch !== batch || existing.hiringHint !== hiring) {
        await db
          .update(companies)
          .set({ ycBatch: batch, hiringHint: hiring })
          .where(eq(companies.id, existing.id));
        result.updated += 1;
      }
      continue;
    }
    const base = slugify(c.slug || c.name) || 'company';
    let inserted = false;
    for (let attempt = 0; attempt < 20 && !inserted; attempt += 1) {
      const rows = await db
        .insert(companies)
        .values({
          name: c.name.trim(),
          slug: attempt === 0 ? base : `${base}-${attempt + 1}`,
          domain,
          website: c.website ?? null,
          ycBatch: batch,
          hiringHint: c.isHiring === true,
          description: c.one_liner ?? null,
          logoUrl: c.small_logo_thumb_url ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: companies.id });
      inserted = rows.length > 0;
    }
    if (inserted) result.imported += 1;
    else result.skipped += 1;
  }
  return result;
}

export interface DiscoverSummary {
  checked: number;
  found: number;
  notFound: number;
  byProvider: Record<string, number>;
  notes: { company: string; note: string }[];
}

export interface DiscoverDeps {
  db: Db;
  fetcher: PoliteFetcher;
  registry: Registry;
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * Detects an ATS for companies that have a website but no live source. Companies queued for
 * re-detection (their feed went 404 for 14 days) go first, then companies flagged as hiring.
 */
export async function discoverSources(
  deps: DiscoverDeps,
  options: { limit?: number; concurrency?: number } = {},
): Promise<DiscoverSummary> {
  const { db } = deps;
  const pending = await db.execute<{ id: number; name: string; website: string }>(sql`
    select c.id::int as "id", c.name as "name", c.website as "website"
    from companies c
    where c.website is not null and c.opt_out = false
      and (c.detect_checked_at is null or c.redetect_at is not null)
      and not exists (select 1 from sources s where s.company_id = c.id and s.status <> 'dead')
    order by (c.redetect_at is null), c.hiring_hint desc, c.id
    limit ${options.limit ?? 200}`);

  const summary: DiscoverSummary = { checked: 0, found: 0, notFound: 0, byProvider: {}, notes: [] };
  const limit = pLimit(options.concurrency ?? 5);

  await Promise.all(
    [...pending].map((company) =>
      limit(async () => {
        const now = deps.now?.() ?? new Date();
        let note: string | null;
        try {
          const result = await detectSourceForWebsite(company.website, {
            fetcher: deps.fetcher,
            registry: deps.registry,
            companyName: company.name,
          });
          note = result.note;
          if (result.found) {
            const { provider, slug, url } = result.found;
            const kind = deps.registry.get(provider)?.kind ?? 'ats';
            await db
              .insert(sources)
              .values({ companyId: company.id, kind, provider, slug, url })
              .onConflictDoNothing();
            summary.found += 1;
            summary.byProvider[provider] = (summary.byProvider[provider] ?? 0) + 1;
            deps.log?.(
              `${company.name}: ${provider} ${slug ?? url} (${result.found.jobCount} jobs)`,
            );
          } else {
            summary.notFound += 1;
          }
        } catch (err) {
          note = err instanceof Error ? err.message : String(err);
          summary.notFound += 1;
        }
        if (note) summary.notes.push({ company: company.name, note: note.slice(0, 200) });
        summary.checked += 1;
        await db
          .update(companies)
          .set({ detectCheckedAt: now, redetectAt: null })
          .where(eq(companies.id, company.id));
      }),
    ),
  );
  return summary;
}

const listedCompany = z.object({ name: z.string().min(1), website: z.string().min(1) });
const companyList = z.array(listedCompany);

export interface CompanyListResult {
  listed: number;
  added: number;
  queued: number;
  skipped: number;
}

/**
 * Imports a hand-kept seed list (name + website), such as seed/india-companies.json, and puts
 * every company on it at the front of the discovery queue. Companies that already have a live
 * source are left alone.
 */
export async function importCompanyList(
  db: Db,
  data: unknown,
  now: Date = new Date(),
): Promise<CompanyListResult> {
  const list = parseFeed('company list', companyList, data);
  const result: CompanyListResult = { listed: list.length, added: 0, queued: 0, skipped: 0 };

  for (const item of list) {
    const domain = companyDomainFromUrl(item.website);
    if (!domain) {
      result.skipped += 1;
      continue;
    }
    const [existing] = await db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.domain, domain));
    if (existing) {
      const live = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from sources where company_id = ${existing.id} and status <> 'dead'`,
      );
      if ((live[0]?.n ?? 0) > 0) {
        result.skipped += 1;
        continue;
      }
      await db
        .update(companies)
        .set({ hiringHint: true, redetectAt: now, website: item.website })
        .where(eq(companies.id, existing.id));
      result.queued += 1;
      continue;
    }
    const base = slugify(item.name) || 'company';
    let inserted = false;
    for (let attempt = 0; attempt < 20 && !inserted; attempt += 1) {
      const rows = await db
        .insert(companies)
        .values({
          name: item.name.trim(),
          slug: attempt === 0 ? base : `${base}-${attempt + 1}`,
          domain,
          website: item.website,
          hiringHint: true,
          redetectAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: companies.id });
      inserted = rows.length > 0;
    }
    if (inserted) result.added += 1;
    else result.skipped += 1;
  }
  return result;
}
