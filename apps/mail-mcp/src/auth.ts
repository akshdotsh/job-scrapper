// One-time Gmail consent: `corepack pnpm exec tsx --env-file-if-exists=.env apps/mail-mcp/src/auth.ts`.
// Prints a URL to open, waits for Google to redirect back to this machine, and saves the token
// outside the repo (GMAIL_TOKEN_PATH, or the user's config directory).
import { runGmailAuthFlow } from '@branchroles/agent';

try {
  const { tokenPath } = await runGmailAuthFlow({ print: (line) => console.log(line) });
  console.log(`Done. The mail server and the worker will read the token from ${tokenPath}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
