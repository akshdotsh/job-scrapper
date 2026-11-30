// Plain SQL migrations: every file in migrations/ is applied once, in name order, inside a
// transaction. Applied files are recorded in _migrations with a checksum, so editing an applied
// migration is caught instead of silently ignored.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { requireDatabaseUrl } from './client';

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations',
);

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function migrate(
  databaseUrl: string,
  dir: string = MIGRATIONS_DIR,
): Promise<MigrationResult> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
  try {
    await sql`create table if not exists _migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`;
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const done = new Map(
      (await sql<{ name: string; checksum: string }[]>`select name, checksum from _migrations`).map(
        (r) => [r.name, r.checksum],
      ),
    );
    const result: MigrationResult = { applied: [], skipped: [] };
    for (const file of files) {
      const body = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(body.replace(/\r\n/g, '\n')).digest('hex');
      const previous = done.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(
            `Migration ${file} was edited after it was applied. Add a new migration instead.`,
          );
        }
        result.skipped.push(file);
        continue;
      }
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`insert into _migrations (name, checksum) values (${file}, ${checksum})`;
      });
      result.applied.push(file);
    }
    return result;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  migrate(requireDatabaseUrl())
    .then((r) => {
      console.log(`Applied ${r.applied.length} migration(s): ${r.applied.join(', ') || 'none'}`);
      console.log(`Already applied: ${r.skipped.length}`);
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    });
}
