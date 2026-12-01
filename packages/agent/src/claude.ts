// The Claude client: one structured request in, one validated JSON answer out.
// Structured output goes through the SDK's `output_config.format` + zodOutputFormat helper
// (no prompt-and-pray JSON, no assistant prefill: prefill is a 400 on current models).
// messages.create() is used instead of messages.parse() so stop_reason is checked before the
// text is parsed: parse() throws on the truncated JSON of a max_tokens or refusal response.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  ClaudeRefusalError,
  type ClaudeClient,
  type ModelTier,
  type StructuredRequest,
} from './claude-types';

export const DEFAULT_MODEL_FAST = 'claude-haiku-5-5';
export const DEFAULT_MODEL_DRAFT = 'claude-opus-5-5';

const DEFAULT_MAX_TOKENS: Record<ModelTier, number> = { fast: 4096, draft: 8000 };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

/** A request the API answered with an error, or an answer that could not be used. */
export class ClaudeRequestError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ClaudeRequestError';
  }
}

/** The slice of the SDK the client uses. Tests pass a stub here; nothing else may. */
export interface AnthropicMessagesApi {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): PromiseLike<Anthropic.Message>;
  };
}

export interface ClaudeClientOptions {
  /** Replaces the real SDK client. For tests only. */
  api?: AnthropicMessagesApi;
}

type Env = Record<string, string | undefined>;

function effortFrom(value: string | undefined, fallback: Effort | null): Effort | null {
  const v = value?.trim().toLowerCase();
  if (!v) return fallback;
  if (v === 'none' || v === 'off') return null;
  return EFFORTS.find((e) => e === v) ?? fallback;
}

/**
 * Builds the request body. Exported so a test can check the caching layout without the SDK.
 *
 * Cache layout (prefix order is system, then messages): the system prompt, then each
 * cachedContext block, then the varying user text. One breakpoint sits on the last stable
 * block, so everything before the user text is one cached prefix. Nothing in that prefix may
 * vary per request (no timestamps, no ids).
 */
export function buildMessageParams<T>(
  request: StructuredRequest<T>,
  model: string,
  effort: Effort | null,
): Anthropic.MessageCreateParamsNonStreaming {
  const context = (request.cachedContext ?? []).filter((block) => block.trim() !== '');
  const cache = { type: 'ephemeral' as const };

  const system: Anthropic.TextBlockParam[] = [
    {
      type: 'text',
      text: request.system,
      ...(context.length === 0 ? { cache_control: cache } : {}),
    },
  ];
  const content: Anthropic.TextBlockParam[] = context.map((text, i) => ({
    type: 'text',
    text,
    ...(i === context.length - 1 ? { cache_control: cache } : {}),
  }));
  content.push({ type: 'text', text: request.user });

  // No temperature/top_p/top_k and no thinking budget: current models reject them. `thinking`
  // is left out so each model runs its own default (adaptive, always on for Opus 5.5).
  return {
    model,
    max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS[request.tier],
    system,
    messages: [{ role: 'user', content }],
    output_config: {
      ...(effort ? { effort } : {}),
      format: zodOutputFormat(request.schema),
    },
  };
}

function describeApiError(error: unknown): ClaudeRequestError {
  // Most specific first. Messages never include the key: the SDK does not echo it.
  if (error instanceof Anthropic.AuthenticationError) {
    return new ClaudeRequestError(
      'Claude API rejected the credentials (401). Check ANTHROPIC_API_KEY.',
      401,
      false,
      { cause: error },
    );
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new ClaudeRequestError(
      'Claude API denied access (403): the key may not have access to this model.',
      403,
      false,
      { cause: error },
    );
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new ClaudeRequestError(
      'Claude API returned 404: check the model ids in CLAUDE_MODEL_FAST / CLAUDE_MODEL_DRAFT.',
      404,
      false,
      { cause: error },
    );
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ClaudeRequestError(
      `Claude API rejected the request (400): ${error.message}`,
      400,
      false,
      {
        cause: error,
      },
    );
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ClaudeRequestError(
      'Claude API rate limit reached (429). Try again later.',
      429,
      true,
      {
        cause: error,
      },
    );
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ClaudeRequestError('Claude API request timed out.', undefined, true, {
      cause: error,
    });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ClaudeRequestError('Could not reach the Claude API.', undefined, true, {
      cause: error,
    });
  }
  if (error instanceof Anthropic.InternalServerError) {
    return new ClaudeRequestError(
      `Claude API server error (${error.status ?? '5xx'}). Try again later.`,
      error.status,
      true,
      { cause: error },
    );
  }
  if (error instanceof Anthropic.APIError) {
    return new ClaudeRequestError(
      `Claude API error (${error.status ?? 'unknown'}): ${error.message}`,
      error.status,
      false,
      { cause: error },
    );
  }
  return new ClaudeRequestError(
    `Claude request failed: ${error instanceof Error ? error.message : String(error)}`,
    undefined,
    false,
    { cause: error },
  );
}

/**
 * The real client. Models come from CLAUDE_MODEL_FAST / CLAUDE_MODEL_DRAFT so they can change
 * without a code change. The SDK reads ANTHROPIC_API_KEY itself; it is never logged here.
 */
export function createClaudeClient(
  env: Env = process.env,
  options: ClaudeClientOptions = {},
): ClaudeClient {
  const models: Record<ModelTier, string> = {
    fast: env.CLAUDE_MODEL_FAST?.trim() || DEFAULT_MODEL_FAST,
    draft: env.CLAUDE_MODEL_DRAFT?.trim() || DEFAULT_MODEL_DRAFT,
  };
  // Fast tier: low effort (scoring and checks are short classification work). Draft tier: the
  // model's own default. Set either to "none" for a model that has no effort parameter.
  const efforts: Record<ModelTier, Effort | null> = {
    fast: effortFrom(env.CLAUDE_EFFORT_FAST, 'low'),
    draft: effortFrom(env.CLAUDE_EFFORT_DRAFT, null),
  };

  let api = options.api;
  const getApi = (): AnthropicMessagesApi => {
    if (api) return api;
    if (!env.ANTHROPIC_API_KEY) {
      throw new Error(
        'ANTHROPIC_API_KEY is not set. Put it in the environment (or .env); never in the repo.',
      );
    }
    // With the real environment the SDK picks the key up on its own.
    api = env === process.env ? new Anthropic() : new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    return api;
  };

  return {
    async structured<T>(request: StructuredRequest<T>): Promise<T> {
      const client = getApi();
      const params = buildMessageParams(request, models[request.tier], efforts[request.tier]);

      let message: Anthropic.Message;
      try {
        message = await client.messages.create(params);
      } catch (error) {
        throw describeApiError(error);
      }

      if (message.stop_reason === 'refusal') {
        throw new ClaudeRefusalError(message.stop_details?.category ?? null);
      }
      if (message.stop_reason === 'max_tokens') {
        throw new ClaudeRequestError(
          `Claude stopped at the max_tokens limit (${params.max_tokens}) before finishing the answer. ` +
            'Raise maxTokens for this call.',
          undefined,
          false,
        );
      }

      const text = message.content.find((block) => block.type === 'text')?.text;
      if (text === undefined) {
        throw new ClaudeRequestError(
          `Claude returned no text (stop_reason ${message.stop_reason ?? 'unknown'}).`,
          undefined,
          false,
        );
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (error) {
        throw new ClaudeRequestError('Claude returned text that is not JSON.', undefined, false, {
          cause: error,
        });
      }
      // The API constrains the shape, but limits such as integer ranges are not enforced there.
      const parsed = request.schema.safeParse(json);
      if (!parsed.success) {
        throw new ClaudeRequestError(
          `Claude's answer does not match the expected shape: ${parsed.error.message}`,
          undefined,
          false,
          { cause: parsed.error },
        );
      }
      return parsed.data;
    },
  };
}

export type FakeClaudeHandler = (req: StructuredRequest<unknown>) => unknown | Promise<unknown>;

/**
 * A ClaudeClient for tests. The handler's return value is validated against the request's
 * schema, so a test fails when a prompt's schema and its fake answer drift apart.
 */
export function fakeClaudeClient(
  handler: FakeClaudeHandler,
): ClaudeClient & { calls: StructuredRequest<unknown>[] } {
  const calls: StructuredRequest<unknown>[] = [];
  return {
    calls,
    async structured<T>(request: StructuredRequest<T>): Promise<T> {
      const seen = request as StructuredRequest<unknown>;
      calls.push(seen);
      const value = await handler(seen);
      return request.schema.parse(value);
    },
  };
}
