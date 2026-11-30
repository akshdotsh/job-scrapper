// Global test setup. CLAUDE.md rule: tests never hit the network. Any test that reaches the
// real fetch fails immediately; tests that need HTTP pass a fake fetch into the code under test.
import { beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.stubGlobal('fetch', (input: unknown) => {
    const url = input instanceof Request ? input.url : String(input);
    throw new Error(`Network access is blocked in tests. Tried to fetch: ${url}`);
  });
});
