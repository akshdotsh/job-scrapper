import { expect } from 'vitest';
import type { HttpRequest, HttpResponse, RawJob } from '../src/index';
import { readFixture, type FakeHttp } from '../src/testing';

/** The same checks core.test.ts applies to the first three adapters. */
export function expectWellFormed(jobs: RawJob[]) {
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) {
    expect(job.sourceId).not.toBe('');
    expect(job.title).not.toBe('');
    expect(job.applyUrl).toMatch(/^https:\/\//);
    expect(job.descriptionHtml.length).toBeGreaterThan(50);
    if (job.postedAt !== null) expect(new Date(job.postedAt).toISOString()).toBe(job.postedAt);
  }
  expect(new Set(jobs.map((j) => j.sourceId)).size).toBe(jobs.length);
}

export const urlsOf = (http: FakeHttp) => http.calls.map((c) => c.url);

export interface Reply {
  status?: number;
  fixture?: string;
  body?: string;
  /** Final URL after redirects, when it differs from the one requested. */
  url?: string;
}

/**
 * Like fakeHttp, but the answer is chosen by a function, so a test can route on the POST body
 * (Workday) or pretend a redirect happened (BambooHR). No answer means 404.
 */
export function scriptedHttp(
  answer: (url: string, req: HttpRequest) => Reply | undefined,
): FakeHttp {
  const calls: FakeHttp['calls'] = [];
  return {
    calls,
    async request(url, req = {}): Promise<HttpResponse> {
      calls.push({ url, req });
      const reply = answer(url, req);
      if (!reply) return { status: 404, headers: new Headers(), text: 'Not found', url };
      const text = reply.fixture ? await readFixture(reply.fixture) : (reply.body ?? '');
      return { status: reply.status ?? 200, headers: new Headers(), text, url: reply.url ?? url };
    },
  };
}
