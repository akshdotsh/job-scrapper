import { describe, expect, it } from 'vitest';
import {
  noopLlmFallback,
  normalizeJob,
  normalizeJobWithFallback,
  type LlmAnswerCache,
  type LlmFallback,
  type LlmJobAnswer,
  type LlmJobQuestion,
} from '../src/index';
import { rawJob } from './helpers';

function fakeLlm(answer: LlmJobAnswer) {
  const questions: LlmJobQuestion[] = [];
  const llm: LlmFallback = {
    async classify(question) {
      questions.push(question);
      return answer;
    },
  };
  return { llm, questions };
}

function fakeCache(initial: Record<string, LlmJobAnswer> = {}) {
  const store = new Map(Object.entries(initial));
  const reads: string[] = [];
  const cache: LlmAnswerCache = {
    async get(hash) {
      reads.push(hash);
      return store.get(hash);
    },
    async set(hash, answer) {
      store.set(hash, answer);
    },
  };
  return { cache, store, reads };
}

/** Everything the rules cannot settle: odd location, unknown title, vague limits and years. */
const murky = rawJob({
  title: 'General Application',
  locationText: 'EMEA, flexible',
  descriptionHtml:
    '<p>You must be based in EMEA.</p><p>Several years of experience in a similar role.</p>',
});
/** A job the rules settle completely. */
const clear = rawJob({ workplaceType: 'onsite' });

const fullAnswer: LlmJobAnswer = {
  locations: [{ city: 'Lisbon', country: 'pt' }],
  remoteScope: 'region',
  category: 'operations',
  visaSponsorship: false,
  countryLimit: ['PT', 'es', 'not-a-code'],
  limitEvidence: 'You must be based in EMEA.',
  minYears: 3,
  maxYears: 6,
};

describe('normalizeJobWithFallback', () => {
  it('has something for the fallback to do in the murky job and nothing in the clear one', () => {
    expect(normalizeJob(murky).unresolved).toEqual([
      'location',
      'remoteScope',
      'category',
      'limits',
      'years',
    ]);
    expect(normalizeJob(clear).unresolved).toEqual([]);
  });

  it('does not call the LLM or the cache when nothing is unresolved', async () => {
    const { llm, questions } = fakeLlm(fullAnswer);
    const { cache, reads } = fakeCache();
    const job = await normalizeJobWithFallback(clear, { llm, cache });
    expect(job).toEqual(normalizeJob(clear));
    expect(questions).toHaveLength(0);
    expect(reads).toHaveLength(0);
  });

  it('asks only about the unresolved fields, with a 1,500 character excerpt', async () => {
    const { llm, questions } = fakeLlm({});
    const long = rawJob({
      title: 'General Application',
      descriptionHtml: `<p>${'word '.repeat(600)}</p>`,
      workplaceType: 'onsite',
    });
    await normalizeJobWithFallback(long, { llm });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      title: 'General Application',
      locationText: 'Berlin, Germany',
      unresolved: ['category'],
    });
    expect(questions[0]?.excerpt).toHaveLength(1500);
  });

  it('fills the unresolved fields from the answer and recomputes countries', async () => {
    const { llm } = fakeLlm(fullAnswer);
    const job = await normalizeJobWithFallback(murky, { llm });
    expect(job).toMatchObject({
      locations: [{ city: 'Lisbon', country: 'PT' }],
      countries: ['PT'],
      remoteScope: 'region',
      category: 'operations',
      visaSponsorship: false,
      countryLimit: ['PT', 'ES'],
      limitEvidence: 'You must be based in EMEA.',
      minYears: 3,
      maxYears: 6,
      unresolved: [],
    });
  });

  it('lets the rules win wherever they decided', async () => {
    const decided = rawJob({
      title: 'Senior Backend Engineer',
      locationText: 'Berlin, Germany; Somewhere Nice',
      workplaceType: 'hybrid',
      descriptionHtml: '<p>We do not sponsor visas. 5+ years of experience.</p>',
    });
    const rules = normalizeJob(decided);
    expect(rules.unresolved).toEqual(['location']);

    const { llm } = fakeLlm({
      ...fullAnswer,
      remoteScope: 'worldwide',
      category: 'sales',
      visaSponsorship: true,
      minYears: 1,
    });
    const job = await normalizeJobWithFallback(decided, { llm });
    // Only the location was open: the LLM's place is added to the one the rules found.
    expect(job.locations).toEqual([
      { city: 'Berlin', country: 'DE' },
      { city: 'Lisbon', country: 'PT' },
    ]);
    expect(job.countries).toEqual(['DE', 'PT']);
    expect(job).toMatchObject({
      remoteScope: 'hybrid',
      category: 'engineering',
      visaSponsorship: false,
      countryLimit: [],
      minYears: 5,
      maxYears: null,
      contentHash: rules.contentHash,
      unresolved: [],
    });
  });

  it('keeps a field unresolved when the answer leaves it out or is not valid', async () => {
    const { llm } = fakeLlm({
      category: 'wizardry' as never,
      remoteScope: 'unknown',
      minYears: 9,
      maxYears: 2,
    });
    const job = await normalizeJobWithFallback(murky, { llm });
    expect(job).toMatchObject({ category: null, remoteScope: 'unknown', minYears: null });
    expect(job.unresolved).toEqual(['location', 'remoteScope', 'category', 'limits', 'years']);
  });

  it('uses a cached answer without calling the LLM', async () => {
    const hash = normalizeJob(murky).contentHash;
    const { cache, reads } = fakeCache({ [hash]: { category: 'support' } });
    const { llm, questions } = fakeLlm(fullAnswer);
    const job = await normalizeJobWithFallback(murky, { llm, cache });
    expect(questions).toHaveLength(0);
    expect(reads).toEqual([hash]);
    expect(job.category).toBe('support');
    expect(job.remoteScope).toBe('unknown');
  });

  it('stores the answer under the content hash and reuses it next time', async () => {
    const { cache, store } = fakeCache();
    const { llm, questions } = fakeLlm(fullAnswer);
    const first = await normalizeJobWithFallback(murky, { llm, cache });
    const second = await normalizeJobWithFallback(murky, { llm, cache });
    expect(questions).toHaveLength(1);
    expect(store.get(first.contentHash)).toEqual(fullAnswer);
    expect(second).toEqual(first);
  });

  it('defaults to the no-op fallback, which answers nothing and is not cached', async () => {
    expect(
      await noopLlmFallback.classify({
        title: '',
        locationText: null,
        excerpt: '',
        unresolved: [],
      }),
    ).toEqual({});
    const { cache, store } = fakeCache();
    const job = await normalizeJobWithFallback(murky, { cache });
    expect(job).toEqual(normalizeJob(murky));
    expect(store.size).toBe(0);
    expect(await normalizeJobWithFallback(murky)).toEqual(normalizeJob(murky));
  });

  it('returns the rules result when the LLM fails, and reports the error', async () => {
    const errors: unknown[] = [];
    const llm: LlmFallback = {
      async classify() {
        throw new Error('rate limited');
      },
    };
    const { cache, store } = fakeCache();
    const job = await normalizeJobWithFallback(murky, {
      llm,
      cache,
      onError: (e) => errors.push(e),
    });
    expect(job).toEqual(normalizeJob(murky));
    expect(errors).toHaveLength(1);
    expect(store.size).toBe(0);
  });
});
