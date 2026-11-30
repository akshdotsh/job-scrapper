// The only way the rest of the system talks to Claude. Everything that needs a model takes a
// ClaudeClient, so tests pass a fake and never call the API.
import type { ZodType } from 'zod';

/** 'fast' = CLAUDE_MODEL_FAST (scoring, checks, classification); 'draft' = CLAUDE_MODEL_DRAFT (writing). */
export type ModelTier = 'fast' | 'draft';

export interface StructuredRequest<T> {
  tier: ModelTier;
  /** Stable instructions. Sent as the system prompt and cached. */
  system: string;
  /**
   * Stable reference material that repeats across calls (profile, sample emails). Sent before
   * the user message and cached with prompt caching, in the order given.
   */
  cachedContext?: string[];
  /** The part that changes per call. */
  user: string;
  /** The shape of the answer. The response is validated against it. */
  schema: ZodType<T>;
  maxTokens?: number;
}

export interface ClaudeClient {
  /** One request, one validated JSON answer. Throws ClaudeRefusalError when the model declines. */
  structured<T>(request: StructuredRequest<T>): Promise<T>;
}

export class ClaudeRefusalError extends Error {
  constructor(readonly category: string | null) {
    super(`Claude declined the request${category ? ` (${category})` : ''}`);
    this.name = 'ClaudeRefusalError';
  }
}

/** A page fetcher that already obeys robots.txt and per-domain spacing (see @branchroles/crawler). */
export interface PageFetcher {
  /** Resolves with the page, or with status 0 and empty text when the page may not be fetched. */
  get(url: string): Promise<{ status: number; text: string }>;
}
