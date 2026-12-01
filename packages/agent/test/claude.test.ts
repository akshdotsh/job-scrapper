import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildMessageParams,
  ClaudeRefusalError,
  ClaudeRequestError,
  createClaudeClient,
  fakeClaudeClient,
  type AnthropicMessagesApi,
  type StructuredRequest,
} from '../src/index';

const schema = z.object({ score: z.number().int().min(0).max(100), reasons: z.array(z.string()) });

const request: StructuredRequest<z.infer<typeof schema>> = {
  tier: 'fast',
  system: 'You score jobs.',
  cachedContext: ['PROFILE ...', 'SAMPLES ...'],
  user: 'Job: Backend Engineer',
  schema,
};

function message(overrides: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: '{"score":82,"reasons":["fits"]}', citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    ...overrides,
  } as Anthropic.Message;
}

/** A stand-in for the SDK: records the request and answers with a canned message. */
function stubApi(answer: Anthropic.Message | Error) {
  const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const api: AnthropicMessagesApi = {
    messages: {
      async create(params) {
        seen.push(params);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
  return { api, seen };
}

describe('buildMessageParams', () => {
  it('puts the cache breakpoint on the last stable block and the varying text after it', () => {
    const params = buildMessageParams(request, 'claude-haiku-5-5', 'low');
    expect(params.system).toEqual([{ type: 'text', text: 'You score jobs.' }]);
    expect(params.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'PROFILE ...' },
          { type: 'text', text: 'SAMPLES ...', cache_control: { type: 'ephemeral' } },
          { type: 'text', text: 'Job: Backend Engineer' },
        ],
      },
    ]);
  });

  it('caches the system prompt when there is no other stable context', () => {
    const params = buildMessageParams({ ...request, cachedContext: ['', '  '] }, 'm', null);
    expect(params.system).toEqual([
      { type: 'text', text: 'You score jobs.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(params.messages[0]?.content).toEqual([{ type: 'text', text: 'Job: Backend Engineer' }]);
  });

  it('uses at most one breakpoint and an identical prefix for identical input', () => {
    const a = JSON.stringify(buildMessageParams(request, 'm', 'low'));
    const b = JSON.stringify(buildMessageParams({ ...request, user: 'another job' }, 'm', 'low'));
    expect(a.match(/cache_control/g)).toHaveLength(1);
    const prefix = a.slice(0, a.indexOf('Job: Backend Engineer'));
    expect(b.startsWith(prefix)).toBe(true);
  });

  it('asks for structured output and sends no sampling or thinking-budget parameters', () => {
    const params = buildMessageParams(request, 'claude-haiku-5-5', 'low');
    expect(params.output_config?.format?.type).toBe('json_schema');
    expect(params.output_config?.format?.schema).toMatchObject({ type: 'object' });
    expect(params.output_config?.effort).toBe('low');
    for (const key of ['temperature', 'top_p', 'top_k', 'thinking'])
      expect(params).not.toHaveProperty(key);
    // No assistant prefill: the only message is the user turn.
    expect(params.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('defaults max_tokens by tier and leaves effort out when there is none', () => {
    expect(buildMessageParams(request, 'm', 'low').max_tokens).toBe(4096);
    const draft = buildMessageParams({ ...request, tier: 'draft' }, 'm', null);
    expect(draft.max_tokens).toBe(8000);
    expect(draft.output_config).not.toHaveProperty('effort');
    expect(buildMessageParams({ ...request, maxTokens: 500 }, 'm', null).max_tokens).toBe(500);
  });
});

describe('createClaudeClient', () => {
  it('takes model ids from the environment, with the documented defaults', async () => {
    const defaults = stubApi(message({}));
    const client = createClaudeClient({}, { api: defaults.api });
    await client.structured(request);
    await client.structured({ ...request, tier: 'draft' });
    expect(defaults.seen.map((p) => p.model)).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);

    const custom = stubApi(message({}));
    const env = { CLAUDE_MODEL_FAST: 'fast-model', CLAUDE_MODEL_DRAFT: 'draft-model' };
    await createClaudeClient(env, { api: custom.api }).structured({ ...request, tier: 'draft' });
    expect(custom.seen[0]?.model).toBe('draft-model');
  });

  it('returns the validated answer', async () => {
    const { api } = stubApi(message({}));
    expect(await createClaudeClient({}, { api }).structured(request)).toEqual({
      score: 82,
      reasons: ['fits'],
    });
  });

  it('throws ClaudeRefusalError on a refusal, before reading the text', async () => {
    const { api } = stubApi(
      message({
        stop_reason: 'refusal',
        stop_details: { type: 'refusal', category: 'general_harms', explanation: null },
        content: [],
      } as Partial<Anthropic.Message>),
    );
    const error = await createClaudeClient({}, { api })
      .structured(request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClaudeRefusalError);
    expect((error as ClaudeRefusalError).category).toBe('general_harms');
  });

  it('throws a clear error when the answer was cut off at max_tokens', async () => {
    const { api } = stubApi(
      message({
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: '{"score":8', citations: null }],
      }),
    );
    await expect(createClaudeClient({}, { api }).structured(request)).rejects.toThrow(/max_tokens/);
  });

  it('rejects an answer that breaks the schema even though the API returned it', async () => {
    const { api } = stubApi(
      message({ content: [{ type: 'text', text: '{"score":140,"reasons":[]}', citations: null }] }),
    );
    await expect(createClaudeClient({}, { api }).structured(request)).rejects.toBeInstanceOf(
      ClaudeRequestError,
    );
  });

  it('maps SDK errors by class and marks rate limits retryable', async () => {
    const rateLimited = Anthropic.APIError.generate(
      429,
      { error: { message: 'slow down' } },
      'slow down',
      new Headers(),
    );
    expect(rateLimited).toBeInstanceOf(Anthropic.RateLimitError);
    const error = await createClaudeClient({}, { api: stubApi(rateLimited).api })
      .structured(request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClaudeRequestError);
    expect(error).toMatchObject({ status: 429, retryable: true });

    const unauthorised = Anthropic.APIError.generate(
      401,
      { error: { message: 'bad key' } },
      'bad key',
      new Headers(),
    );
    const authError = await createClaudeClient({}, { api: stubApi(unauthorised).api })
      .structured(request)
      .catch((e: unknown) => e);
    expect(authError).toMatchObject({ status: 401, retryable: false });
    expect(String((authError as Error).message)).toContain('ANTHROPIC_API_KEY');
  });

  it('names the env var when the key is missing, at call time', async () => {
    const client = createClaudeClient({});
    await expect(client.structured(request)).rejects.toThrow(/ANTHROPIC_API_KEY is not set/);
  });
});

describe('fakeClaudeClient', () => {
  it('records calls and validates what the handler returns', async () => {
    const good = fakeClaudeClient(() => ({ score: 71, reasons: [] }));
    expect(await good.structured(request)).toEqual({ score: 71, reasons: [] });
    expect(good.calls).toHaveLength(1);
    expect(good.calls[0]?.user).toBe('Job: Backend Engineer');

    const drifted = fakeClaudeClient(() => ({ score: 'high' }));
    await expect(drifted.structured(request)).rejects.toThrow();
  });
});
