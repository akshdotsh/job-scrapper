// HTTP for feeds: 20-second timeout, three retries with backoff, an identifying User-Agent.
// Everything takes an injected fetch so tests run against fixtures and never touch the network.
import pRetry, { AbortError } from 'p-retry';
import type { ZodType } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    message?: string,
  ) {
    super(message ?? `HTTP ${status} from ${url}`);
    this.name = 'HttpError';
  }
}

/** The response parsed, but its shape is not one we recognise. Never treated as "no jobs". */
export class FeedShapeError extends Error {
  constructor(
    readonly provider: string,
    detail: string,
  ) {
    super(`Unrecognised ${provider} response: ${detail}`);
    this.name = 'FeedShapeError';
  }
}

export interface HttpRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  text: string;
  url: string;
}

export interface HttpClient {
  /** Resolves for any status below 500 except 429; throws HttpError after retries otherwise. */
  request(url: string, req?: HttpRequest): Promise<HttpResponse>;
}

export interface HttpClientOptions {
  fetch?: typeof fetch;
  userAgent?: string;
  timeoutMs?: number;
  retries?: number;
  /** Base delay for backoff; tests set it to 0. */
  minDelayMs?: number;
}

export function defaultUserAgent(): string {
  if (process.env.BOT_USER_AGENT) return process.env.BOT_USER_AGENT;
  const site = (process.env.SITE_URL ?? 'https://branchroles.com').replace(/\/$/, '');
  const email = process.env.CONTACT_EMAIL ?? 'hello@branchroles.com';
  return `BranchRolesBot/1.0 (+${site}/bot; ${email})`;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const retries = options.retries ?? 3;
  const minDelayMs = options.minDelayMs ?? 1_000;

  return {
    async request(url, req = {}) {
      return pRetry(
        async () => {
          // Looked up per call so a test's stubbed global fetch is honoured.
          const doFetch = options.fetch ?? globalThis.fetch;
          let res: Response;
          try {
            res = await doFetch(url, {
              method: req.method ?? 'GET',
              headers: {
                'User-Agent': options.userAgent ?? defaultUserAgent(),
                Accept: 'application/json, text/xml;q=0.9, */*;q=0.8',
                ...req.headers,
              },
              body: req.body,
              signal: AbortSignal.timeout(timeoutMs),
              redirect: 'follow',
            });
          } catch (err) {
            // Network failure or timeout: retry.
            throw new Error(`Request to ${url} failed: ${String(err)}`, { cause: err });
          }
          if (res.status >= 500) {
            await res.body?.cancel().catch(() => undefined);
            throw new HttpError(res.status, url); // retried
          }
          if (res.status === 429) {
            await res.body?.cancel().catch(() => undefined);
            // Told to slow down: do not hammer. The source is retried on the next run.
            throw new AbortError(new HttpError(429, url, `HTTP 429 (rate limited) from ${url}`));
          }
          return {
            status: res.status,
            headers: res.headers,
            text: await res.text(),
            url: res.url || url,
          };
        },
        { retries, minTimeout: minDelayMs, factor: 2, randomize: minDelayMs > 0 },
      );
    },
  };
}

/** Body text for a 2xx, null for a 404, HttpError for anything else. */
export async function getText(
  http: HttpClient,
  url: string,
  req?: HttpRequest,
): Promise<string | null> {
  const res = await http.request(url, req);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, url);
  return res.text;
}

/** Parsed JSON for a 2xx, null for a 404, an error for anything else (including non-JSON). */
export async function getJson(
  http: HttpClient,
  url: string,
  req?: HttpRequest,
): Promise<unknown | null> {
  const text = await getText(http, url, req);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FeedShapeError(
      new URL(url).hostname,
      `body is not JSON (starts "${text.slice(0, 60)}")`,
    );
  }
}

/** Zod validation that fails loudly: an unknown shape is an error, not an empty list. */
export function parseFeed<T>(provider: string, schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first ? `${first.path.join('.') || '(root)'}: ${first.message}` : 'unknown issue';
    throw new FeedShapeError(provider, where);
  }
  return result.data;
}

/** The HTTP status behind an error thrown by an adapter, when there is one. */
export function httpStatusOf(err: unknown): number | null {
  if (err instanceof HttpError) return err.status;
  if (err instanceof Error && err.cause !== undefined) return httpStatusOf(err.cause);
  return null;
}
