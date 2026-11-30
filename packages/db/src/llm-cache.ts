import { and, eq } from 'drizzle-orm';
import type { Db } from './client';
import { llmCache } from './schema';

/** LLM results are cached by (kind, key) so an unchanged job or page is never processed twice. */
export async function llmCacheGet<T>(db: Db, kind: string, key: string): Promise<T | undefined> {
  const [row] = await db
    .select({ value: llmCache.value })
    .from(llmCache)
    .where(and(eq(llmCache.kind, kind), eq(llmCache.key, key)));
  return row ? (row.value as T) : undefined;
}

export async function llmCacheSet(
  db: Db,
  kind: string,
  key: string,
  value: unknown,
): Promise<void> {
  await db
    .insert(llmCache)
    .values({ kind, key, value })
    .onConflictDoUpdate({ target: [llmCache.kind, llmCache.key], set: { value } });
}
