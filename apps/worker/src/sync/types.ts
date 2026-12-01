import type { Registry, RawJob } from '@branchroles/adapters';
import type { Db } from '@branchroles/db';
import type { NormalizedJob } from '@branchroles/normalizer';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** A database handle or an open transaction on it. */
export type DbLike = Db | Tx;

export interface SyncDeps {
  db: Db;
  registry: Registry;
  /** Raw job in, common shape out. Defaults to the rules-first normaliser. */
  normalize: (raw: RawJob) => Promise<NormalizedJob>;
  now?: () => Date;
  log?: (message: string) => void;
  /** Rewrite every job in the feed even when its hash is unchanged (after a rules change). */
  force?: boolean;
}

export type RunStatus = 'ok' | 'not_found' | 'error';

export interface SourceOutcome {
  sourceId: number;
  provider: string;
  status: RunStatus;
  httpStatus: number | null;
  found: number;
  added: number;
  changed: number;
  closed: number;
  error: string | null;
}

export interface SyncSummary {
  sources: number;
  ok: number;
  notFound: number;
  errors: number;
  found: number;
  added: number;
  changed: number;
  closed: number;
  outcomes: SourceOutcome[];
}
