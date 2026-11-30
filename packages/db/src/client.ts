import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;
export type Sql = ReturnType<typeof postgres>;

export interface DbHandle {
  db: Db;
  sql: Sql;
  close(): Promise<void>;
}

export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  }
  return url;
}

export function connect(
  url: string = requireDatabaseUrl(),
  options: { max?: number } = {},
): DbHandle {
  const sql = postgres(url, {
    max: options.max ?? 10,
    onnotice: () => undefined,
  });
  const db = drizzle(sql, { schema });
  return { db, sql, close: () => sql.end({ timeout: 5 }) };
}

let shared: DbHandle | undefined;

/** One pooled connection per process. Used by the website and the worker CLI. */
export function getDb(): Db {
  shared ??= connect();
  return shared.db;
}

export async function closeDb(): Promise<void> {
  if (shared) {
    await shared.close();
    shared = undefined;
  }
}
