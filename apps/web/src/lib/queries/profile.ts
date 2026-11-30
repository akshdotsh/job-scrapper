// The single profile row the apply agent works from.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';
import { profileDataSchema, type ProfileData } from '@branchroles/agent/profile';
import { toDate } from './rows';

export interface StoredProfile {
  /** Parsed data, or null when the stored JSON no longer fits the schema. */
  data: ProfileData | null;
  raw: unknown;
  resumePath: string;
  updatedAt: Date | null;
}

export async function getProfile(db: Db): Promise<StoredProfile | null> {
  const rows = await db.execute<Record<string, unknown>>(
    sql`select data as "data", resume_path as "resumePath", updated_at as "updatedAt"
        from profile where id = 1`,
  );
  const row = rows[0];
  if (!row) return null;
  const parsed = profileDataSchema.safeParse(row.data);
  return {
    data: parsed.success ? parsed.data : null,
    raw: row.data,
    resumePath: (row.resumePath as string | null) ?? '',
    updatedAt: toDate(row.updatedAt),
  };
}

/** Inserts or replaces the profile. The resume path is only changed when one is given. */
export async function saveProfile(db: Db, data: ProfileData, resumePath?: string): Promise<void> {
  const json = JSON.stringify(data);
  await db.execute(sql`
    insert into profile (id, data, resume_path)
    values (1, ${json}::jsonb, ${resumePath ?? ''})
    on conflict (id) do update
      set data = excluded.data,
          resume_path = case when ${resumePath ?? null}::text is null
                             then profile.resume_path else excluded.resume_path end,
          updated_at = now()`);
}

/** Removes one saved answer by position, checking it is still the one the page showed. */
export async function removeExtraFact(db: Db, index: number, question: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ data: unknown }>(
      sql`select data as "data" from profile where id = 1 for update`,
    );
    const parsed = profileDataSchema.safeParse(rows[0]?.data);
    if (!parsed.success) return false;
    const facts = parsed.data.profile.extraFacts;
    if (facts[index]?.question !== question) return false;
    const next: ProfileData = {
      ...parsed.data,
      profile: { ...parsed.data.profile, extraFacts: facts.filter((_, i) => i !== index) },
    };
    await tx.execute(
      sql`update profile set data = ${JSON.stringify(next)}::jsonb, updated_at = now() where id = 1`,
    );
    return true;
  });
}

export interface CityName extends Record<string, unknown> {
  id: number;
  name: string;
  country: string;
  admin1: string | null;
}

export async function getCitiesByIds(db: Db, ids: number[]): Promise<CityName[]> {
  const clean = ids.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 50);
  if (clean.length === 0) return [];
  const rows = await db.execute<CityName>(sql`
    select id::int as "id", name as "name", country as "country", admin1 as "admin1"
    from cities
    where id in (${sql.join(
      clean.map((id) => sql`${id}`),
      sql`, `,
    )})`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return clean.flatMap((id) => byId.get(id) ?? []);
}
