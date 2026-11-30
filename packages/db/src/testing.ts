// Test helper: a fresh, fully migrated database per test file, dropped afterwards.
// Needs the local Postgres from docker-compose.yml (`pnpm db:up`).
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { connect, type DbHandle } from './client';
import { migrate } from './migrate';

export const TEST_ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export interface TestDb extends DbHandle {
  url: string;
  /** Close connections and drop the database. */
  destroy(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const name = `test_${randomBytes(6).toString('hex')}`;
  const admin = postgres(TEST_ADMIN_URL, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`create database ${name}`);
  } catch (err) {
    await admin.end({ timeout: 1 }).catch(() => undefined);
    throw new Error(
      `Could not reach the test Postgres at ${TEST_ADMIN_URL}. Start it with "pnpm db:up" ` +
        `(docker compose) or set TEST_DATABASE_URL. Cause: ${String(err)}`,
      { cause: err },
    );
  }
  await admin.end({ timeout: 5 });

  const url = new URL(TEST_ADMIN_URL);
  url.pathname = `/${name}`;
  await migrate(url.toString());
  const handle = connect(url.toString(), { max: 4 });

  return {
    ...handle,
    url: url.toString(),
    async destroy() {
      await handle.close();
      const cleanup = postgres(TEST_ADMIN_URL, { max: 1, onnotice: () => undefined });
      try {
        await cleanup.unsafe(`drop database if exists ${name} with (force)`);
      } finally {
        await cleanup.end({ timeout: 5 });
      }
    },
  };
}
