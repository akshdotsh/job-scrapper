// Test helpers: an HttpClient that serves saved fixtures, so adapter tests never hit the network.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpClient, HttpRequest, HttpResponse } from './http';

export const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures',
);

export async function readFixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES_DIR, name), 'utf8');
}

export interface FakeRoute {
  /** Matched against the full request URL: exact string, prefix ending in '*', or a RegExp. */
  url: string | RegExp;
  method?: 'GET' | 'POST';
  status?: number;
  /** Fixture file name under fixtures/. */
  fixture?: string;
  /** Inline body, used when there is no fixture. */
  body?: string;
  headers?: Record<string, string>;
}

export interface FakeHttp extends HttpClient {
  /** Every request made, in order. */
  calls: { url: string; req: HttpRequest }[];
}

/** Any URL without a route answers 404, like an ATS does for an unknown slug. */
export function fakeHttp(routes: FakeRoute[]): FakeHttp {
  const calls: FakeHttp['calls'] = [];
  const matches = (route: FakeRoute, url: string, method: string) => {
    if ((route.method ?? 'GET') !== method) return false;
    if (route.url instanceof RegExp) return route.url.test(url);
    if (route.url.endsWith('*')) return url.startsWith(route.url.slice(0, -1));
    return route.url === url;
  };
  return {
    calls,
    async request(url, req = {}): Promise<HttpResponse> {
      calls.push({ url, req });
      const route = routes.find((r) => matches(r, url, req.method ?? 'GET'));
      if (!route) return { status: 404, headers: new Headers(), text: 'Not found', url };
      const text = route.fixture ? await readFixture(route.fixture) : (route.body ?? '');
      return { status: route.status ?? 200, headers: new Headers(route.headers), text, url };
    },
  };
}
