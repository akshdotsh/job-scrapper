// The Gmail implementation of MailProvider, and the one-time OAuth consent flow.
// Secrets stay out of the repo: the OAuth client file and the saved token must both live
// outside the working tree, and neither is ever logged.
// The Google libraries are loaded on first use so importing @branchroles/agent stays light.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { gmail_v1 } from '@googleapis/gmail';
import type { Credentials, OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { buildRawMessage } from './mime';
import type { DraftInput, MailMessage, MailProvider, Thread, ThreadSummary } from './types';

type Env = Record<string, string | undefined>;

/** Drafts and sending, plus reading threads and labels. Nothing broader. */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
];

export interface GmailOptions {
  env?: Env;
  /** OAuth desktop client JSON from Google Cloud. Default: GMAIL_OAUTH_CLIENT_PATH. */
  clientPath?: string;
  /** Where the token is kept. Default: GMAIL_TOKEN_PATH, else the user's config directory. */
  tokenPath?: string;
  /** Optional From header, e.g. "Your Name <you@yourdomain.com>". Default: MAIL_FROM, else Gmail's own. */
  from?: string;
  /** Replaces the Gmail API client. For tests only. */
  api?: gmail_v1.Gmail;
}

// ---------------------------------------------------------------------------------------------
// Where secrets live.

export function defaultConfigDir(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'branchroles');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'branchroles');
}

/** The monorepo root (the folder holding pnpm-workspace.yaml), found from this file. */
export function findRepoRoot(
  start: string = path.dirname(fileURLToPath(import.meta.url)),
): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isInside(file: string, folder: string): boolean {
  const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const relative = path.relative(fold(path.resolve(folder)), fold(path.resolve(file)));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function assertOutsideRepo(file: string, what: string, repoRoot: string | null): void {
  if (repoRoot && isInside(file, repoRoot)) {
    throw new Error(
      `${what} must be kept outside the repository (${repoRoot}) so it can never be committed. ` +
        `Move it, for example to ${defaultConfigDir()}.`,
    );
  }
}

/** GMAIL_TOKEN_PATH, or gmail-token.json in the config directory. Refuses a path in the repo. */
export function resolveTokenPath(
  options: { env?: Env; tokenPath?: string } = {},
  repoRoot: string | null = findRepoRoot(),
): string {
  const env = options.env ?? process.env;
  const chosen = options.tokenPath ?? env.GMAIL_TOKEN_PATH?.trim();
  const file = path.resolve(chosen || path.join(defaultConfigDir(env), 'gmail-token.json'));
  assertOutsideRepo(file, 'The Gmail token', repoRoot);
  return file;
}

const clientFile = z.object({
  installed: z.object({ client_id: z.string().min(1), client_secret: z.string().min(1) }),
});

async function readClientSecrets(
  options: { env?: Env; clientPath?: string },
  repoRoot: string | null,
): Promise<{ clientId: string; clientSecret: string }> {
  const env = options.env ?? process.env;
  const file = options.clientPath ?? env.GMAIL_OAUTH_CLIENT_PATH?.trim();
  if (!file) {
    throw new Error(
      'GMAIL_OAUTH_CLIENT_PATH is not set. Point it at the OAuth desktop client JSON downloaded from Google Cloud.',
    );
  }
  assertOutsideRepo(path.resolve(file), 'The Gmail OAuth client file', repoRoot);
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error(`Could not read the OAuth client file at GMAIL_OAUTH_CLIENT_PATH (${file}).`);
  }
  const parsed = clientFile.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      'The OAuth client file is not a "Desktop app" client: it has no "installed" section with client_id and client_secret.',
    );
  }
  return {
    clientId: parsed.data.installed.client_id,
    clientSecret: parsed.data.installed.client_secret,
  };
}

const tokenFile = z.looseObject({ refresh_token: z.string().min(1) });

async function saveToken(file: string, token: Credentials): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(token, null, 2), { mode: 0o600 });
  // Owner-only where the OS supports it; on Windows the user profile's own ACL applies.
  await chmod(file, 0o600).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// Reading messages.

function decodeBase64Url(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

function plainTextOf(part: gmail_v1.Schema$MessagePart | undefined): string | null {
  if (!part) return null;
  if (part.mimeType === 'text/plain' && part.body?.data) return decodeBase64Url(part.body.data);
  for (const child of part.parts ?? []) {
    const text = plainTextOf(child);
    if (text !== null) return text;
  }
  return null;
}

/** Maps a Gmail message (format=full) onto MailMessage. */
export function toMailMessage(message: gmail_v1.Schema$Message): MailMessage {
  const headers: Record<string, string> = {};
  for (const header of message.payload?.headers ?? []) {
    if (header.name && header.value != null) headers[header.name.toLowerCase()] = header.value;
  }
  const millis = Number(message.internalDate);
  const snippet = message.snippet ?? '';
  return {
    id: message.id ?? '',
    from: headers['from'] ?? '',
    to: headers['to'] ?? '',
    subject: headers['subject'] ?? '',
    date: Number.isFinite(millis) && millis > 0 ? new Date(millis) : null,
    snippet,
    body: plainTextOf(message.payload ?? undefined) ?? snippet,
    sentByMe: (message.labelIds ?? []).includes('SENT'),
    headers,
  };
}

// ---------------------------------------------------------------------------------------------
// The provider.

async function loadGmailApi(options: GmailOptions): Promise<gmail_v1.Gmail> {
  const repoRoot = findRepoRoot();
  const tokenPath = resolveTokenPath(options, repoRoot);
  const { clientId, clientSecret } = await readClientSecrets(options, repoRoot);

  let stored: Credentials;
  try {
    stored = tokenFile.parse(JSON.parse(await readFile(tokenPath, 'utf8')));
  } catch {
    throw new Error(
      `No usable Gmail token at ${tokenPath}. Run the one-time consent first: pnpm exec tsx apps/mail-mcp/src/auth.ts`,
    );
  }

  const { OAuth2Client: OAuth2 } = await import('google-auth-library');
  const auth: OAuth2Client = new OAuth2({ clientId, clientSecret });
  auth.setCredentials(stored);
  // Google may rotate tokens on refresh: keep the file current, never losing the refresh token.
  auth.on('tokens', (fresh) => {
    stored = { ...stored, ...fresh, refresh_token: fresh.refresh_token ?? stored.refresh_token };
    void saveToken(tokenPath, stored).catch(() => undefined);
  });

  const { gmail } = await import('@googleapis/gmail');
  return gmail({ version: 'v1', auth });
}

/**
 * Returns at once and touches nothing until the first call: the OAuth client file and the
 * token are read, and the Google libraries loaded, when a method is first used. A missing
 * token therefore fails the first mailbox call, with a message saying how to create it.
 */
export function createGmailProvider(options: GmailOptions = {}): MailProvider {
  const env = options.env ?? process.env;
  const from = options.from ?? (env.MAIL_FROM?.trim() || undefined);
  const userId = 'me';
  const labelIds = new Map<string, string>();

  let loading: Promise<gmail_v1.Gmail> | undefined;
  const gmailApi = (): Promise<gmail_v1.Gmail> => {
    if (options.api) return Promise.resolve(options.api);
    loading ??= loadGmailApi(options);
    // A failed load (no token yet) is retried on the next call instead of being remembered.
    loading.catch(() => {
      loading = undefined;
    });
    return loading;
  };

  async function labelId(name: string): Promise<string> {
    const known = labelIds.get(name);
    if (known) return known;
    const api = await gmailApi();
    const list = await api.users.labels.list({ userId });
    for (const label of list.data.labels ?? []) {
      if (label.id && label.name) labelIds.set(label.name, label.id);
    }
    const existing = labelIds.get(name);
    if (existing) return existing;
    const created = await api.users.labels.create({
      userId,
      requestBody: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
    });
    if (!created.data.id)
      throw new Error(`Gmail did not return an id for the new label "${name}".`);
    labelIds.set(name, created.data.id);
    return created.data.id;
  }

  /** Message-ID and References of the last message, so a reply threads for every mail client. */
  async function replyHeaders(
    threadId: string,
  ): Promise<{ inReplyTo?: string; references?: string }> {
    const api = await gmailApi();
    const thread = await api.users.threads.get({
      userId,
      id: threadId,
      format: 'metadata',
      metadataHeaders: ['Message-ID', 'References'],
    });
    const last = thread.data.messages?.at(-1);
    const header = (name: string) =>
      last?.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? undefined;
    const messageId = header('message-id');
    if (!messageId) return {};
    const earlier = header('references');
    return { inReplyTo: messageId, references: earlier ? `${earlier} ${messageId}` : messageId };
  }

  return {
    async createDraft(input: DraftInput) {
      const attachment = input.attachmentPath
        ? {
            filename: input.attachmentName ?? path.basename(input.attachmentPath),
            content: await readFile(input.attachmentPath),
          }
        : undefined;
      const reply = input.threadId ? await replyHeaders(input.threadId) : {};
      const raw = buildRawMessage({
        to: input.to,
        from,
        subject: input.subject,
        body: input.body,
        attachment,
        ...reply,
      });
      const api = await gmailApi();
      const created = await api.users.drafts.create({
        userId,
        requestBody: { message: { raw, threadId: input.threadId } },
      });
      if (!created.data.id) throw new Error('Gmail did not return a draft id.');
      return {
        draftId: created.data.id,
        threadId: created.data.message?.threadId ?? input.threadId,
      };
    },

    async sendDraft(draftId: string) {
      const api = await gmailApi();
      const sent = await api.users.drafts.send({ userId, requestBody: { id: draftId } });
      if (!sent.data.id || !sent.data.threadId) {
        throw new Error('Gmail did not return the sent message id and thread id.');
      }
      return { messageId: sent.data.id, threadId: sent.data.threadId };
    },

    async searchThreads(query: string): Promise<ThreadSummary[]> {
      const api = await gmailApi();
      const list = await api.users.threads.list({ userId, q: query, maxResults: 25 });
      return (list.data.threads ?? []).flatMap((t) =>
        t.id ? [{ id: t.id, snippet: t.snippet ?? '' }] : [],
      );
    },

    async getThread(id: string): Promise<Thread> {
      const api = await gmailApi();
      const thread = await api.users.threads.get({ userId, id, format: 'full' });
      return { id, messages: (thread.data.messages ?? []).map(toMailMessage) };
    },

    async labelThread(id: string, label: string) {
      const addLabelIds = [await labelId(label)];
      const api = await gmailApi();
      await api.users.threads.modify({ userId, id, requestBody: { addLabelIds } });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// One-time consent.

export interface GmailAuthOptions {
  env?: Env;
  clientPath?: string;
  tokenPath?: string;
  /** Where the consent URL is shown. Default: stderr. */
  print?: (line: string) => void;
  /** How long to wait for the browser. Default: five minutes. */
  timeoutMs?: number;
}

/**
 * The OAuth desktop flow: prints a URL for the owner to open, receives the redirect on a
 * loopback port, exchanges the code (with PKCE) and saves the token outside the repo.
 */
export async function runGmailAuthFlow(
  options: GmailAuthOptions = {},
): Promise<{ tokenPath: string }> {
  const print = options.print ?? ((line: string) => console.error(line));
  const repoRoot = findRepoRoot();
  const tokenPath = resolveTokenPath(options, repoRoot);
  const { clientId, clientSecret } = await readClientSecrets(options, repoRoot);
  const { OAuth2Client: OAuth2, CodeChallengeMethod } = await import('google-auth-library');

  const state = randomBytes(16).toString('hex');
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('Could not open a local port for the OAuth redirect.');
  }
  const redirectUri = `http://127.0.0.1:${address.port}`;
  const auth = new OAuth2({ clientId, clientSecret, redirectUri });
  const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync();

  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for the Google consent screen.')),
        options.timeoutMs ?? 5 * 60 * 1000,
      );
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', redirectUri);
        const got = url.searchParams.get('code');
        const failed = url.searchParams.get('error');
        if (!got && !failed) {
          res.writeHead(404).end();
          return;
        }
        const ok = Boolean(got) && url.searchParams.get('state') === state;
        res.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(
          ok ? 'Gmail access granted. You can close this tab.' : 'Gmail access was not granted.',
        );
        clearTimeout(timer);
        if (ok && got) resolve(got);
        else
          reject(
            new Error(
              `Google did not grant access${failed ? ` (${failed})` : ' (state mismatch)'}.`,
            ),
          );
      });

      print('Open this URL in your browser and approve access for the mailbox you send from:');
      print(
        auth.generateAuthUrl({
          access_type: 'offline',
          prompt: 'consent',
          scope: GMAIL_SCOPES,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: CodeChallengeMethod.S256,
        }),
      );
    });

    const { tokens } = await auth.getToken({ code, codeVerifier, redirect_uri: redirectUri });
    if (!tokens.refresh_token) {
      throw new Error(
        'Google returned no refresh token. Remove this app under myaccount.google.com/permissions and run the flow again.',
      );
    }
    await saveToken(tokenPath, tokens);
    print(`Token saved to ${tokenPath}`);
    return { tokenPath };
  } finally {
    server.close();
  }
}
