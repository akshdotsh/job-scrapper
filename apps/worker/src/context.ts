// Wires the real implementations together for the CLI: database, HTTP, polite fetcher,
// every adapter including the custom careers-page one, and the normaliser.
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  createHttpClient,
  createRegistry,
  type HttpClient,
  type RawJob,
  type Registry,
  type SourceRef,
} from '@branchroles/adapters';
import { createClaudeClient, type ClaudeClient } from '@branchroles/agent';
import {
  createCustomAdapter,
  createPlaywrightCapture,
  createPoliteFetcher,
  type CustomResolution,
  type PoliteFetcher,
  type PoliteGetOptions,
} from '@branchroles/crawler';
import { closeDb, getDb, jobs, sources, type Db } from '@branchroles/db';
import { normalizeJobWithFallback, type NormalizedJob } from '@branchroles/normalizer';
import { claudeNormaliseFallback, claudePageExtractor, dbLlmAnswerCache } from './llm';

/** Thrown from the custom adapter's hook when a careers page turned out to embed an ATS. */
export class SourceReplaced extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceReplaced';
  }
}

export interface WorkerContext {
  db: Db;
  http: HttpClient;
  fetcher: PoliteFetcher;
  registry: Registry;
  /** Present only when ANTHROPIC_API_KEY is set. */
  claude: ClaudeClient | null;
  normalize: (raw: RawJob) => Promise<NormalizedJob>;
  close(): Promise<void>;
}

const on = (value: string | undefined) => value === '1' || value === 'true';

export async function createWorkerContext(
  env: NodeJS.ProcessEnv = process.env,
): Promise<WorkerContext> {
  const db = getDb();
  const http = createHttpClient();
  const fetcher = createPoliteFetcher();
  const claude = env.ANTHROPIC_API_KEY ? createClaudeClient(env) : null;
  const atsRegistry = createRegistry(http);

  // Validators from the last fetch of each custom page, for conditional requests.
  const validators = new Map<string, PoliteGetOptions>();
  const rows = await db
    .select({ url: sources.url, etag: sources.etag, lastModified: sources.lastModified })
    .from(sources)
    .where(eq(sources.provider, 'custom'));
  for (const row of rows) {
    if (row.url && (row.etag || row.lastModified)) {
      validators.set(row.url, { etag: row.etag, lastModified: row.lastModified });
    }
  }

  const custom = createCustomAdapter({
    fetcher,
    registry: atsRegistry,
    browser: on(env.CUSTOM_BROWSER_CAPTURE) ? createPlaywrightCapture() : undefined,
    extractor: claude && on(env.CUSTOM_LLM_EXTRACT) ? claudePageExtractor(claude, db) : undefined,
    validatorsFor: (ref: SourceRef) => (ref.url ? validators.get(ref.url) : undefined),
    onResolution: (ref, resolution) => applyCustomResolution(db, ref, resolution),
  });
  const registry = createRegistry(http, [custom]);

  const llm = claude && on(env.NORMALISE_WITH_LLM) ? claudeNormaliseFallback(claude) : undefined;
  const cache = dbLlmAnswerCache(db);

  return {
    db,
    http,
    fetcher,
    registry,
    claude,
    normalize: (raw) => normalizeJobWithFallback(raw, { llm, cache }),
    close: closeDb,
  };
}

/**
 * What the custom ladder learned about a careers page, written back to its sources row:
 * new validators; a discovered JSON endpoint replaces the page URL so later runs call it
 * directly; an embedded ATS becomes a proper ATS source and retires this one.
 */
export async function applyCustomResolution(
  db: Db,
  ref: SourceRef,
  resolution: CustomResolution,
): Promise<void> {
  if (!ref.url) return;
  const [row] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.provider, 'custom'), eq(sources.url, ref.url)));
  if (!row) return;

  if (resolution.step === 'ats' && resolution.ats) {
    const { provider, slug, url } = resolution.ats;
    await db
      .insert(sources)
      .values({ companyId: row.companyId, kind: 'ats', provider, slug, url })
      .onConflictDoNothing();
    await db
      .update(jobs)
      .set({ closedAt: sql`now()` })
      .where(and(eq(jobs.sourceId, row.id), isNull(jobs.closedAt)));
    const reason = `Replaced by the ${provider} source ${slug ?? url ?? ''}`.trim();
    await db
      .update(sources)
      .set({ status: 'dead', deadReason: reason })
      .where(eq(sources.id, row.id));
    // Stops this run from also storing the jobs under the retired custom source.
    throw new SourceReplaced(reason);
  }

  await db
    .update(sources)
    .set({
      etag: resolution.etag,
      lastModified: resolution.lastModified,
      ...(resolution.step === 'api' && resolution.endpoint ? { url: resolution.endpoint } : {}),
    })
    .where(eq(sources.id, row.id));
}
