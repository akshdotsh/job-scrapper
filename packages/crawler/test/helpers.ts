// Test helpers: a fake fetch that serves routes from memory, so crawler tests never hit the network.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  atsToSource,
  createCoreAtsAdapters,
  type Registry,
  type SourceAdapter,
} from '@branchroles/adapters';
import { fakeHttp, type FakeHttp, type FakeRoute } from '@branchroles/adapters/testing';
import { createPoliteFetcher, type PoliteFetcher, type PoliteFetcherOptions } from '../src/index';

export const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures',
);

export function readFixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES_DIR, name), 'utf8');
}

export interface FakeReply {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

export interface FakeCall {
  url: string;
  headers: Headers;
}

export interface FakeFetch {
  fetch: typeof fetch;
  /** Every request made, in order. */
  calls: FakeCall[];
  /** Requested URLs without the robots.txt lookups. */
  pages(): string[];
}

type Route = FakeReply | ((call: FakeCall) => FakeReply | Promise<FakeReply>);

/** Any URL without a route answers 404, which for robots.txt means "no restrictions". */
export function fakeFetch(routes: Record<string, Route>): FakeFetch {
  const calls: FakeCall[] = [];
  const doFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const call = { url, headers: new Headers(init?.headers) };
    calls.push(call);
    const route = routes[url];
    const reply = typeof route === 'function' ? await route(call) : (route ?? { status: 404 });
    const status = reply.status ?? 200;
    const noBody = status === 204 || status === 304;
    return new Response(noBody ? null : (reply.body ?? ''), { status, headers: reply.headers });
  };
  return {
    fetch: doFetch as typeof fetch,
    calls,
    pages: () => calls.map((c) => c.url).filter((url) => !url.endsWith('/robots.txt')),
  };
}

export const html = (body: string): FakeReply => ({
  body,
  headers: { 'content-type': 'text/html; charset=utf-8' },
});

export const json = (value: unknown): FakeReply => ({
  body: typeof value === 'string' ? value : JSON.stringify(value),
  headers: { 'content-type': 'application/json' },
});

export const GREENHOUSE = (slug: string) =>
  `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
export const LEVER = (slug: string) => `https://api.lever.co/v0/postings/${slug}?mode=json`;
export const ASHBY = (slug: string) =>
  `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;

/**
 * Greenhouse, Lever and Ashby over saved feeds (the adapters package's own fixtures). Built by
 * hand rather than with createRegistry() so adapters added there later cannot change these tests.
 */
export function coreRegistry(routes: FakeRoute[]): { registry: Registry; http: FakeHttp } {
  const http = fakeHttp(routes);
  const adapters: SourceAdapter[] = createCoreAtsAdapters(http).map(atsToSource);
  const byProvider = new Map(adapters.map((a) => [a.provider, a]));
  const registry: Registry = {
    get: (provider) => byProvider.get(provider),
    all: () => [...byProvider.values()],
    detect(urlOrHtml) {
      for (const adapter of adapters) {
        const hit = adapter.detect?.(urlOrHtml);
        if (hit) return { provider: adapter.provider, ...hit };
      }
      return null;
    },
  };
  return { registry, http };
}

/** A real polite fetcher over a fake fetch, with the two-second waits skipped. */
export function instantFetcher(fake: FakeFetch, options: PoliteFetcherOptions = {}): PoliteFetcher {
  return createPoliteFetcher({ fetch: fake.fetch, sleep: async () => undefined, ...options });
}
