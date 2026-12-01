// Entry point: `pnpm mail-mcp`. Speaks MCP over stdio, so stdout carries protocol messages
// only: anything for a person goes to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createGmailProvider, type MailProvider } from '@branchroles/agent';
import { closeDb, getDb } from '@branchroles/db';
import { buildMailServer } from './tools';

let mail: MailProvider | undefined;

const server = buildMailServer({
  // Both are created on first use: the server starts and lists its tools even before
  // DATABASE_URL or the Gmail token exist, and the first tool call says what is missing.
  db: () => getDb(),
  mail: () => (mail ??= createGmailProvider()),
});

const shutdown = () => {
  void server
    .close()
    .then(() => closeDb())
    .finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
console.error('mail MCP server ready on stdio');
