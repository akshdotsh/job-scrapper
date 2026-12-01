// The `mail` MCP server's five tools (docs/GUIDE.md "Sending through an email MCP server").
// The tools are thin: every rule about sending lives in @branchroles/agent, in code. A model
// calling send_draft cannot talk its way past the approval check, the suppression list, the
// daily cap, the spacing or the working-hours window.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  findApplicationByDraftId,
  isEmail,
  isSuppressed,
  sendApprovedDraft,
  SendRefused,
  THREAD_LABELS,
  type MailProvider,
} from '@branchroles/agent';
import type { Db } from '@branchroles/db';

export interface MailToolDeps {
  /** Called on first use, so the server can start and list its tools before anything is configured. */
  db: () => Db;
  mail: () => MailProvider;
  now?: () => Date;
  env?: Record<string, string | undefined>;
}

const ok = (value: unknown): CallToolResult => ({
  content: [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
  ],
});
const refused = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

/** Turns anything thrown into an MCP error result instead of a protocol failure. */
async function guarded(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SendRefused) return refused(`Refused (${error.code}): ${error.message}`);
    return refused(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const createDraftInput = {
  to: z.string().describe('Recipient email address'),
  subject: z.string().min(1),
  body: z.string().min(1).describe('Plain text'),
  attachment: z.string().optional().describe('Absolute path of a PDF to attach (the resume)'),
};
export const sendDraftInput = { draft_id: z.string().min(1) };
export const searchThreadsInput = { query: z.string().min(1).describe('Gmail search query') };
export const getThreadInput = { id: z.string().min(1) };
export const labelThreadInput = { id: z.string().min(1), label: z.enum(THREAD_LABELS) };

/** The tool handlers, callable directly (tests) or through the server. */
export function createMailTools(deps: MailToolDeps) {
  const now = deps.now ?? (() => new Date());
  const env = deps.env ?? process.env;

  return {
    async create_draft(args: { to: string; subject: string; body: string; attachment?: string }) {
      return guarded(async () => {
        const to = args.to.trim();
        if (!isEmail(to)) return refused('Refused: "to" must be one email address.');
        if (await isSuppressed(deps.db(), to)) {
          return refused('Refused (suppressed): this recipient is on the suppression list.');
        }
        if (args.attachment !== undefined) {
          const file = args.attachment;
          if (
            !path.isAbsolute(file) ||
            path.extname(file).toLowerCase() !== '.pdf' ||
            !existsSync(file)
          ) {
            return refused(
              'Refused: the attachment must be the absolute path of an existing PDF file.',
            );
          }
        }
        const draft = await deps.mail().createDraft({
          to,
          subject: args.subject,
          body: args.body,
          attachmentPath: args.attachment,
        });
        return ok({
          draft_id: draft.draftId,
          note: 'Saved as a Gmail draft. send_draft sends only drafts that belong to an approved application.',
        });
      });
    },

    async send_draft(args: { draft_id: string }) {
      return guarded(async () => {
        const db = deps.db();
        const application = await findApplicationByDraftId(db, args.draft_id);
        if (!application) {
          return refused(
            'Refused (not_approved): no application is linked to this draft, so nothing marks it approved.',
          );
        }
        const sent = await sendApprovedDraft(db, deps.mail(), application.id, now(), env);
        return ok({
          sent: true,
          application_id: sent.applicationId,
          message_id: sent.messageId,
          thread_id: sent.threadId,
        });
      });
    },

    async search_threads(args: { query: string }) {
      return guarded(async () => ok(await deps.mail().searchThreads(args.query)));
    },

    async get_thread(args: { id: string }) {
      return guarded(async () => ok(await deps.mail().getThread(args.id)));
    },

    async label_thread(args: { id: string; label: (typeof THREAD_LABELS)[number] }) {
      return guarded(async () => {
        await deps.mail().labelThread(args.id, args.label);
        return ok({ labelled: true, id: args.id, label: args.label });
      });
    },
  };
}

export function buildMailServer(deps: MailToolDeps): McpServer {
  const tools = createMailTools(deps);
  const server = new McpServer({ name: 'mail', version: '0.1.0' });

  server.registerTool(
    'create_draft',
    {
      description:
        'Save a Gmail draft and return its id. Refuses recipients on the suppression list.',
      inputSchema: createDraftInput,
    },
    (args) => tools.create_draft(args),
  );
  server.registerTool(
    'send_draft',
    {
      description:
        'Send a Gmail draft. Works only when the database marks its application approved, the recipient is not ' +
        'suppressed, and the daily cap, the spacing between sends and the recipient working hours all allow it. ' +
        'Otherwise it returns an error saying which rule refused.',
      inputSchema: sendDraftInput,
    },
    (args) => tools.send_draft(args),
  );
  server.registerTool(
    'search_threads',
    {
      description: 'Search Gmail threads, to find replies and bounces.',
      inputSchema: searchThreadsInput,
    },
    (args) => tools.search_threads(args),
  );
  server.registerTool(
    'get_thread',
    { description: 'Read one Gmail thread with its messages.', inputSchema: getThreadInput },
    (args) => tools.get_thread(args),
  );
  server.registerTool(
    'label_thread',
    {
      description: 'Tag a thread: applied, replied, interview or rejected.',
      inputSchema: labelThreadInput,
    },
    (args) => tools.label_thread(args),
  );
  return server;
}
