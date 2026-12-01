// The Gmail provider against a hand-written stand-in for the API client. Nothing here was
// captured from real Gmail: the message shapes follow the API reference.
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { gmail_v1 } from '@googleapis/gmail';
import { describe, expect, it } from 'vitest';
import {
  buildMimeMessage,
  buildRawMessage,
  createGmailProvider,
  defaultConfigDir,
  encodeHeaderText,
  findRepoRoot,
  GMAIL_SCOPES,
  resolveTokenPath,
  toMailMessage,
} from '../src/index';

const b64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url');
const decodeRaw = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');

describe('buildMimeMessage', () => {
  it('builds a plain-text message with CRLF line endings', () => {
    const message = buildMimeMessage({
      to: 'sam@acme.test',
      subject: 'Backend Engineer',
      body: 'Hi Sam,\nShort note.\n',
    });
    expect(message).toBe(
      [
        'To: sam@acme.test',
        'Subject: Backend Engineer',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        'Hi Sam,',
        'Short note.',
        '',
        '',
      ].join('\r\n'),
    );
  });

  it('encodes non-ASCII subjects and bodies', () => {
    const message = buildMimeMessage({
      to: 'sam@acme.test',
      subject: 'Zoë – hello',
      body: 'Café ☕',
    });
    const subject = /^Subject: (.+)$/m.exec(message)?.[1] ?? '';
    expect(subject).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    expect(Buffer.from(subject.slice(10, -2), 'base64').toString('utf8')).toBe('Zoë – hello');
    expect(message).toContain('Content-Transfer-Encoding: base64');
    expect(message.trimEnd().endsWith(Buffer.from('Café ☕', 'utf8').toString('base64'))).toBe(
      true,
    );
    // Long non-ASCII headers are split into several encoded words.
    expect(encodeHeaderText('é'.repeat(60)).split('\r\n ').length).toBeGreaterThan(1);
  });

  it('cannot be made to add headers through the subject or the recipient', () => {
    const message = buildMimeMessage({
      to: 'sam@acme.test\r\nBcc: everyone@acme.test',
      subject: 'Hello\r\nBcc: someone@else.test',
      body: 'x',
    });
    expect(message.split('\r\n').filter((line) => /^bcc:/i.test(line))).toEqual([]);
  });

  it('attaches a PDF as multipart/mixed with wrapped base64', () => {
    const pdf = new Uint8Array(200).fill(37);
    const message = buildMimeMessage({
      to: 'sam@acme.test',
      subject: 'Backend Engineer',
      body: 'See attached.',
      attachment: { filename: 'Asha Rao - Resume.pdf', content: pdf },
      boundary: 'BOUNDARY',
    });
    expect(message).toContain('Content-Type: multipart/mixed; boundary="BOUNDARY"');
    const parts = message.split('--BOUNDARY');
    expect(parts).toHaveLength(4);
    expect(parts[1]).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(parts[1]).toContain('See attached.');
    expect(parts[2]).toContain('Content-Type: application/pdf; name="Asha Rao - Resume.pdf"');
    expect(parts[2]).toContain('Content-Disposition: attachment; filename="Asha Rao - Resume.pdf"');
    expect(parts[3]).toBe('--\r\n');
    const encoded = (parts[2]?.split('\r\n\r\n')[1] ?? '').trim().split('\r\n');
    expect(encoded.every((line) => line.length <= 76)).toBe(true);
    expect(Buffer.from(encoded.join(''), 'base64').equals(Buffer.from(pdf))).toBe(true);
  });

  it('threads a reply with In-Reply-To and References', () => {
    const message = buildMimeMessage({
      to: 'sam@acme.test',
      subject: 'Re: Backend Engineer',
      body: 'x',
      inReplyTo: '<b@mail.test>',
      references: '<a@mail.test> <b@mail.test>',
    });
    expect(message).toContain(
      'In-Reply-To: <b@mail.test>\r\nReferences: <a@mail.test> <b@mail.test>',
    );
  });

  it('produces base64url without padding or URL-unsafe characters', () => {
    const raw = buildRawMessage({ to: 'sam@acme.test', subject: 'Hi?', body: 'a>b? yes~' });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeRaw(raw)).toContain('a>b? yes~');
  });
});

describe('toMailMessage', () => {
  it('reads headers, the plain-text part, the date and whether I sent it', () => {
    const message: gmail_v1.Schema$Message = {
      id: 'm1',
      threadId: 't1',
      labelIds: ['INBOX', 'UNREAD'],
      snippet: 'Thanks, can you do',
      internalDate: '1772697600000',
      payload: {
        mimeType: 'multipart/alternative',
        headers: [
          { name: 'From', value: 'Sam Lee <sam@acme.test>' },
          { name: 'To', value: 'asha@owner.test' },
          { name: 'Subject', value: 'Re: Backend Engineer' },
          { name: 'Auto-Submitted', value: 'no' },
        ],
        parts: [
          { mimeType: 'text/plain', body: { data: b64url('Thanks, can you do Friday? – Sam') } },
          { mimeType: 'text/html', body: { data: b64url('<p>Thanks</p>') } },
        ],
      },
    };
    expect(toMailMessage(message)).toEqual({
      id: 'm1',
      from: 'Sam Lee <sam@acme.test>',
      to: 'asha@owner.test',
      subject: 'Re: Backend Engineer',
      date: new Date(1772697600000),
      snippet: 'Thanks, can you do',
      body: 'Thanks, can you do Friday? – Sam',
      sentByMe: false,
      headers: {
        from: 'Sam Lee <sam@acme.test>',
        to: 'asha@owner.test',
        subject: 'Re: Backend Engineer',
        'auto-submitted': 'no',
      },
    });
    expect(toMailMessage({ id: 'm2', labelIds: ['SENT'], snippet: 'short' })).toMatchObject({
      sentByMe: true,
      body: 'short',
      date: null,
    });
  });
});

describe('token location', () => {
  it('defaults to a branchroles folder in the user config directory, outside the repo', () => {
    expect(
      defaultConfigDir({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', 'C:\\Users\\me'),
    ).toBe(path.join('C:\\Users\\me\\AppData\\Roaming', 'branchroles'));
    expect(defaultConfigDir({}, 'linux', '/home/me')).toBe(
      path.join('/home/me', '.config', 'branchroles'),
    );
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '/cfg' }, 'linux', '/home/me')).toBe(
      path.join('/cfg', 'branchroles'),
    );
    const chosen = resolveTokenPath({ env: {} });
    expect(path.basename(chosen)).toBe('gmail-token.json');
  });

  it('refuses a token path inside the repository', () => {
    const repo = findRepoRoot();
    expect(repo).not.toBeNull();
    const inside = path.join(repo ?? '', 'data', 'gmail-token.json');
    expect(() => resolveTokenPath({ env: { GMAIL_TOKEN_PATH: inside } })).toThrow(
      /outside the repository/,
    );
    expect(() =>
      resolveTokenPath({ tokenPath: path.join(repo ?? '', '.gmail-token.json'), env: {} }),
    ).toThrow(/outside the repository/);
    const outside = path.join(os.tmpdir(), 'branchroles-test', 'token.json');
    expect(resolveTokenPath({ env: { GMAIL_TOKEN_PATH: outside } })).toBe(path.resolve(outside));
  });

  it('asks for compose and modify only', () => {
    expect(GMAIL_SCOPES).toEqual([
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.modify',
    ]);
  });
});

/** Records every call and answers from a table, in the `{ data }` shape the client returns. */
function fakeGmailApi(answers: Record<string, unknown>) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const method = (name: string) => async (params: Record<string, unknown>) => {
    calls.push({ method: name, params });
    return { data: answers[name] ?? {} };
  };
  const api = {
    users: {
      drafts: { create: method('drafts.create'), send: method('drafts.send') },
      threads: {
        list: method('threads.list'),
        get: method('threads.get'),
        modify: method('threads.modify'),
      },
      labels: { list: method('labels.list'), create: method('labels.create') },
    },
  } as unknown as gmail_v1.Gmail;
  return { api, calls };
}

describe('createGmailProvider', () => {
  it('returns at once with no arguments and reads nothing until it is used', () => {
    const provider = createGmailProvider();
    expect(typeof provider.sendDraft).toBe('function');
  });

  it('fails the first call with a clear message when the OAuth client is not configured', async () => {
    const outside = path.join(os.tmpdir(), 'branchroles-test', 'missing-token.json');
    const provider = createGmailProvider({ env: { GMAIL_TOKEN_PATH: outside } });
    await expect(provider.searchThreads('x')).rejects.toThrow(/GMAIL_OAUTH_CLIENT_PATH is not set/);
  });

  it('refuses an OAuth client file kept inside the repository', async () => {
    const inside = path.join(findRepoRoot() ?? '', 'client_secret.json');
    const provider = createGmailProvider({ env: { GMAIL_OAUTH_CLIENT_PATH: inside } });
    await expect(provider.searchThreads('x')).rejects.toThrow(/outside the repository/);
  });

  it('creates a draft with the attachment, and threads a follow-up', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'branchroles-gmail-'));
    const resume = path.join(dir, 'resume.pdf');
    await writeFile(resume, '%PDF-1.4 test');
    const { api, calls } = fakeGmailApi({
      'drafts.create': { id: 'r-123', message: { id: 'm-1', threadId: 't-9' } },
      'threads.get': {
        messages: [
          { payload: { headers: [{ name: 'Message-ID', value: '<first@mail.test>' }] } },
          {
            payload: {
              headers: [
                { name: 'Message-Id', value: '<second@mail.test>' },
                { name: 'References', value: '<first@mail.test>' },
              ],
            },
          },
        ],
      },
    });
    const provider = createGmailProvider({ api, env: {} });

    const first = await provider.createDraft({
      to: 'sam@acme.test',
      subject: 'Backend Engineer',
      body: 'See attached.',
      attachmentPath: resume,
      attachmentName: 'Asha Rao - Resume.pdf',
    });
    expect(first).toEqual({ draftId: 'r-123', threadId: 't-9' });
    const created = calls[0]?.params as {
      userId: string;
      requestBody: { message: { raw: string; threadId?: string } };
    };
    expect(created.userId).toBe('me');
    const mime = decodeRaw(created.requestBody.message.raw);
    expect(mime).toContain('To: sam@acme.test');
    expect(mime).toContain('filename="Asha Rao - Resume.pdf"');
    expect(mime).toContain(Buffer.from('%PDF-1.4 test').toString('base64'));
    expect(mime).not.toMatch(/^From:/m);

    await provider.createDraft({
      to: 'sam@acme.test',
      subject: 'Re: Backend Engineer',
      body: 'One more thing.',
      threadId: 't-9',
    });
    expect(calls[1]).toMatchObject({
      method: 'threads.get',
      params: { id: 't-9', format: 'metadata' },
    });
    const reply = calls[2]?.params as typeof created;
    expect(reply.requestBody.message.threadId).toBe('t-9');
    const replyMime = decodeRaw(reply.requestBody.message.raw);
    expect(replyMime).toContain('In-Reply-To: <second@mail.test>');
    expect(replyMime).toContain('References: <first@mail.test> <second@mail.test>');
  });

  it('adds a From header only when MAIL_FROM is set', async () => {
    const { api, calls } = fakeGmailApi({ 'drafts.create': { id: 'r-1' } });
    await createGmailProvider({
      api,
      env: { MAIL_FROM: 'Asha Rao <asha@owner.test>' },
    }).createDraft({
      to: 'sam@acme.test',
      subject: 's',
      body: 'b',
    });
    const params = calls[0]?.params as { requestBody: { message: { raw: string } } };
    expect(decodeRaw(params.requestBody.message.raw)).toContain('From: Asha Rao <asha@owner.test>');
  });

  it('sends a draft by id and returns the message and thread ids', async () => {
    const { api, calls } = fakeGmailApi({ 'drafts.send': { id: 'm-7', threadId: 't-7' } });
    expect(await createGmailProvider({ api, env: {} }).sendDraft('r-123')).toEqual({
      messageId: 'm-7',
      threadId: 't-7',
    });
    expect(calls).toEqual([
      { method: 'drafts.send', params: { userId: 'me', requestBody: { id: 'r-123' } } },
    ]);
  });

  it('searches and reads threads', async () => {
    const { api, calls } = fakeGmailApi({
      'threads.list': { threads: [{ id: 't-1', snippet: 'hello' }, { snippet: 'no id' }] },
      'threads.get': { messages: [{ id: 'm-1', labelIds: ['SENT'], snippet: 'hi' }] },
    });
    const provider = createGmailProvider({ api, env: {} });
    expect(await provider.searchThreads('from:sam@acme.test')).toEqual([
      { id: 't-1', snippet: 'hello' },
    ]);
    expect(calls[0]?.params).toMatchObject({ q: 'from:sam@acme.test' });
    const thread = await provider.getThread('t-1');
    expect(thread.messages).toMatchObject([{ id: 'm-1', sentByMe: true }]);
  });

  it('labels a thread, creating the label the first time', async () => {
    const { api, calls } = fakeGmailApi({
      'labels.list': { labels: [{ id: 'Label_1', name: 'applied' }] },
      'labels.create': { id: 'Label_2', name: 'replied' },
    });
    const provider = createGmailProvider({ api, env: {} });
    await provider.labelThread('t-1', 'applied');
    await provider.labelThread('t-1', 'replied');
    await provider.labelThread('t-2', 'replied');
    expect(calls.map((c) => c.method)).toEqual([
      'labels.list',
      'threads.modify',
      'labels.list',
      'labels.create',
      'threads.modify',
      'threads.modify',
    ]);
    expect(calls[1]?.params).toMatchObject({
      id: 't-1',
      requestBody: { addLabelIds: ['Label_1'] },
    });
    expect(calls[5]?.params).toMatchObject({
      id: 't-2',
      requestBody: { addLabelIds: ['Label_2'] },
    });
  });
});
