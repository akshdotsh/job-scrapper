// Small site queries: home page counts, filter option lists, saved searches, add-company.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';
import { slugify } from '../urls';
import { toDate } from './rows';

export interface CategoryCount extends Record<string, unknown> {
  category: string | null;
  jobs: number;
}

/** Open jobs per category, biggest first. A null category is jobs the normaliser left unsorted. */
export async function getCategoryCounts(db: Db): Promise<CategoryCount[]> {
  const rows = await db.execute<CategoryCount>(sql`
    select j.category as "category", count(*)::int as "jobs"
    from jobs j join companies c on c.id = j.company_id
    where j.closed_at is null and j.canonical_job_id is null and c.opt_out = false
    group by j.category
    order by count(*) desc, j.category nulls last`);
  return [...rows];
}

/** Source providers that currently have open jobs, for the Source select. */
export async function getActiveProviders(db: Db): Promise<string[]> {
  const rows = await db.execute<{ provider: string }>(sql`
    select distinct s.provider as "provider"
    from sources s
    where exists (select 1 from jobs j where j.source_id = s.id and j.closed_at is null)
    order by 1`);
  return rows.map((r) => r.provider);
}

export interface SavedSearchRow {
  id: number;
  name: string;
  query: Record<string, string>;
  channel: 'email' | 'none';
  createdAt: Date | null;
  lastRunAt: Date | null;
}

function cleanQuery(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[key] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[key] = String(v);
  }
  return out;
}

export async function listSavedSearches(db: Db): Promise<SavedSearchRow[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select id::int as "id", name as "name", query as "query", channel as "channel",
      created_at as "createdAt", last_run_at as "lastRunAt"
    from saved_searches
    order by created_at desc, id desc`);
  return rows.map((r) => ({
    id: r.id as number,
    name: r.name as string,
    query: cleanQuery(r.query),
    channel: r.channel === 'none' ? 'none' : 'email',
    createdAt: toDate(r.createdAt),
    lastRunAt: toDate(r.lastRunAt),
  }));
}

export async function createSavedSearch(
  db: Db,
  name: string,
  query: Record<string, string>,
  channel: 'email' | 'none' = 'email',
): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    insert into saved_searches (name, query, channel)
    values (${name}, ${JSON.stringify(query)}::jsonb, ${channel})
    returning id::int as "id"`);
  return rows[0]?.id ?? 0;
}

export async function deleteSavedSearch(db: Db, id: number): Promise<void> {
  await db.execute(sql`delete from saved_searches where id = ${id}`);
}

export async function setSavedSearchChannel(
  db: Db,
  id: number,
  channel: 'email' | 'none',
): Promise<void> {
  await db.execute(sql`update saved_searches set channel = ${channel} where id = ${id}`);
}

// --- add company ----------------------------------------------------------------------------

export interface NewSourceInput {
  companyName: string;
  website: string;
  domain: string;
  kind: 'ats' | 'custom';
  provider: string;
  slug: string | null;
  url: string | null;
}

export interface AddCompanyResult {
  companyId: number;
  companySlug: string;
  sourceId: number;
  /** False when that exact source was already in the table. */
  sourceCreated: boolean;
}

/**
 * Inserts the company (reusing the row with the same domain) and its source. The company slug
 * comes from the name; a number is appended when another company already has it.
 */
export async function addCompanyWithSource(
  db: Db,
  input: NewSourceInput,
): Promise<AddCompanyResult> {
  return db.transaction(async (tx) => {
    const existing = await tx.execute<{ id: number; slug: string }>(
      sql`select id::int as "id", slug as "slug" from companies where domain = ${input.domain}`,
    );
    let company = existing[0];
    if (!company) {
      const base = slugify(input.companyName) || slugify(input.domain) || 'company';
      for (let attempt = 0; attempt < 50 && !company; attempt += 1) {
        const slug = attempt === 0 ? base : `${base}-${attempt + 1}`;
        const inserted = await tx.execute<{ id: number; slug: string }>(sql`
          insert into companies (name, slug, domain, website)
          values (${input.companyName}, ${slug}, ${input.domain}, ${input.website})
          on conflict (slug) do nothing
          returning id::int as "id", slug as "slug"`);
        company = inserted[0];
      }
      if (!company) throw new Error('Could not find a free slug for the company.');
    }
    const inserted = await tx.execute<{ id: number }>(sql`
      insert into sources (company_id, kind, provider, slug, url)
      values (${company.id}, ${input.kind}, ${input.provider}, ${input.slug}, ${input.url})
      on conflict do nothing
      returning id::int as "id"`);
    let sourceId = inserted[0]?.id;
    const sourceCreated = sourceId !== undefined;
    if (sourceId === undefined) {
      const found = await tx.execute<{ id: number }>(sql`
        select id::int as "id" from sources
        where provider = ${input.provider}
          and slug is not distinct from ${input.slug}
          and url is not distinct from ${input.url}`);
      sourceId = found[0]?.id ?? 0;
    }
    return { companyId: company.id, companySlug: company.slug, sourceId, sourceCreated };
  });
}

export interface SubmissionInput {
  name: string;
  website: string;
  status: 'pending' | 'accepted';
  provider?: string | null;
  slug?: string | null;
  note?: string | null;
}

export async function recordSubmission(db: Db, input: SubmissionInput): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    insert into company_submissions (name, website, status, provider, slug, note)
    values (${input.name}, ${input.website}, ${input.status}, ${input.provider ?? null},
      ${input.slug ?? null}, ${input.note ?? null})
    returning id::int as "id"`);
  return rows[0]?.id ?? 0;
}

/** Marks a pending submission accepted once a source was added for it. */
export async function acceptSubmission(
  db: Db,
  id: number,
  provider: string,
  note: string | null,
): Promise<void> {
  await db.execute(sql`
    update company_submissions
    set status = 'accepted', provider = ${provider}, note = coalesce(${note}, note)
    where id = ${id} and status = 'pending'`);
}
