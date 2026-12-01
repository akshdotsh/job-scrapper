// What the site uses from @branchroles/db, minus the package's CLI modules (migrate, seed, the
// GeoNames import). Those read files from paths worked out at run time, which makes the Next
// bundler trace the whole repository into every server function. next.config.ts points the
// bundler's `@branchroles/db` at this file; TypeScript, the tests and the scripts still see the
// real package. If the site ever needs another export, add it here.
export * from '../../../../packages/db/src/schema';
export * as schema from '../../../../packages/db/src/schema';
export {
  connect,
  getDb,
  closeDb,
  requireDatabaseUrl,
  type Db,
  type DbHandle,
  type Sql,
} from '../../../../packages/db/src/client';
export { llmCacheGet, llmCacheSet } from '../../../../packages/db/src/llm-cache';
export * from '../../../../packages/db/src/search';
export {
  annualUsd,
  convertCurrency,
  PERIODS_PER_YEAR,
  usdPerUnit,
} from '../../../../packages/db/src/fx';
