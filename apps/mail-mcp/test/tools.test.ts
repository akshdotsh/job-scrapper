import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeMail, type FakeMail } from '@branchroles/agent';
import {
  applications,
  companies,
  contacts,
  emailSends,
  jobs,
  sources,
  suppression,
} from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { buildMailServer, createMailTools } from '../src/index';

// Wednesday 11:30 in India: inside the sending window for an Indian recipient.
const NOW = new Date('2026-03-04T06:00:00Z');

let t: TestDb;
let mail: FakeMail;
let client: Client;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.destroy();
});

beforeEach(async () => {
  await t.sql`truncate email_sends, applications, contacts, suppression, jobs, sources, companies restart identity cascade`;
  mail = fakeMail();
  const server = buildMailServer({ db: () => t.db, mail: () => mail, now: () => NOW, env: {} });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

/** An application with a Gmail draft in the fake mailbox. */
async function seedDrafted(approved: boolean) {
  const [company] = await t.db
    .insert(companies)
    .values({ name: 'Acme', slug: 'acme', domain: 'acme.test' })
    .returning();
  if (!company) throw new Error('no company');
  const [source] = await t.db
    .insert(sources)
    .values({ companyId: company.id, kind: 'ats', provider: 'greenhouse', slug: 'acme' })
    .returning();
  const [job] = await t.db
    .insert(jobs)
    .values({
      publicId: 'j1',
      companyId: company.id,
      sourceId: source?.id ?? 0,
      sourceJobId: 'j1',
      title: 'Backend Engineer',
      descriptionHtml: '<p>x</p>',
      descriptionText: 'x',
      applyUrl: 'https://jobs.test/j1',
      contentHash: 'h',
      dedupeKey: 'd',
      countries: ['IN'],
    })
    .returning();
  const [contact] = await t.db
    .insert(contacts)
    .values({ companyId: company.id, email: 'sam@acme.test', source: 'manual', verified: true })
    .returning();
  const { draftId } = await mail.createDraft({
    to: 'sam@acme.test',
    subject: 'Backend Engineer',
    body: 'Hello',
  });
  const [application] = await t.db
    .insert(applications)
    .values({
      jobId: job?.id ?? 0,
      score: 80,
      contactId: contact?.id,
      gmailDraftId: draftId,
      status: approved ? 'approved' : 'queued',
      emailApproved: approved,
    })
    .returning();
  if (!application) throw new Error('no application');
  return { application, draftId };
}

type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };
const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as ToolResult;
const text = (result: ToolResult) => result.content.map((c) => c.text ?? '').join('\n');

describe('mail MCP server', () => {
  it('is named mail and exposes exactly the five tools of the guide', async () => {
    expect(client.getServerVersion()?.name).toBe('mail');
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'create_draft',
      'get_thread',
      'label_thread',
      'search_threads',
      'send_draft',
    ]);
    const create = tools.find((tool) => tool.name === 'create_draft');
    expect(Object.keys(create?.inputSchema.properties ?? {}).sort()).toEqual([
      'attachment',
      'body',
      'subject',
      'to',
    ]);
    expect(
      Object.keys(tools.find((tool) => tool.name === 'send_draft')?.inputSchema.properties ?? {}),
    ).toEqual(['draft_id']);
  });

  it('send_draft refuses a draft whose application is not approved', async () => {
    const { draftId } = await seedDrafted(false);
    const result = await call('send_draft', { draft_id: draftId });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Refused \(not_approved\)/);
    expect(mail.sent).toEqual([]);
    expect(await t.db.select().from(emailSends)).toEqual([]);
  });

  it('send_draft refuses a draft that belongs to no application', async () => {
    const loose = await mail.createDraft({ to: 'anyone@elsewhere.test', subject: 's', body: 'b' });
    const result = await call('send_draft', { draft_id: loose.draftId });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/not_approved/);
    expect(mail.sent).toEqual([]);
  });

  it('send_draft refuses a suppressed recipient even when approved', async () => {
    const { draftId } = await seedDrafted(true);
    await t.db.insert(suppression).values({ email: 'sam@acme.test', reason: 'bounced' });
    const result = await call('send_draft', { draft_id: draftId });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Refused \(suppressed\)/);
    expect(mail.sent).toEqual([]);
  });

  it('send_draft refuses at the daily cap and inside the spacing interval', async () => {
    const { application, draftId } = await seedDrafted(true);
    const past = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
    await t.db.insert(emailSends).values(
      Array.from({ length: 15 }, (_, i) => ({
        applicationId: application.id,
        toEmail: `past-${i}@elsewhere.test`,
        kind: 'followup' as const,
        sentAt: past(60 + i * 20),
      })),
    );
    const capped = await call('send_draft', { draft_id: draftId });
    expect(text(capped)).toMatch(/Refused \(daily_cap\)/);

    await t.sql`truncate email_sends restart identity`;
    await t.db.insert(emailSends).values({
      applicationId: application.id,
      toEmail: 'x@elsewhere.test',
      kind: 'followup',
      sentAt: past(3),
    });
    const tooSoon = await call('send_draft', { draft_id: draftId });
    expect(tooSoon.isError).toBe(true);
    expect(text(tooSoon)).toMatch(/Refused \(spacing\)/);
    expect(mail.sent).toEqual([]);
  });

  it('send_draft sends an approved draft through the rules and records it', async () => {
    const { application, draftId } = await seedDrafted(true);
    const result = await call('send_draft', { draft_id: draftId });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ sent: true, application_id: application.id });
    expect(mail.sent).toHaveLength(1);
    const rows = await t.sql`select status from applications where id = ${application.id}`;
    expect(rows[0]?.status).toBe('emailed');
    expect(await t.db.select().from(emailSends)).toHaveLength(1);

    // Calling it again cannot send twice.
    const again = await call('send_draft', { draft_id: draftId });
    expect(again.isError).toBe(true);
    expect(mail.sent).toHaveLength(1);
  });

  it('create_draft saves a draft and refuses suppressed or malformed recipients', async () => {
    const created = await call('create_draft', {
      to: 'sam@acme.test',
      subject: 'Hello',
      body: 'Short note.',
    });
    expect(created.isError).toBeFalsy();
    const { draft_id: draftId } = JSON.parse(text(created)) as { draft_id: string };
    expect(mail.drafts.get(draftId)).toMatchObject({ to: 'sam@acme.test', subject: 'Hello' });

    await t.db.insert(suppression).values({ email: 'stop@acme.test', reason: 'asked_to_stop' });
    const suppressed = await call('create_draft', {
      to: 'Stop@Acme.test',
      subject: 'Hello',
      body: 'x',
    });
    expect(suppressed.isError).toBe(true);
    expect(text(suppressed)).toMatch(/suppression list/);

    const several = await call('create_draft', {
      to: 'a@acme.test, b@acme.test',
      subject: 'Hello',
      body: 'x',
    });
    expect(several.isError).toBe(true);
    const badFile = await call('create_draft', {
      to: 'sam@acme.test',
      subject: 'Hello',
      body: 'x',
      attachment: '/etc/passwd',
    });
    expect(badFile.isError).toBe(true);
    expect(mail.drafts.size).toBe(1);
  });

  it('search_threads, get_thread and label_thread pass through to the mailbox', async () => {
    const { draftId } = await seedDrafted(true);
    await call('send_draft', { draft_id: draftId });
    const threadId = mail.sent[0]?.threadId ?? '';

    const found = JSON.parse(text(await call('search_threads', { query: 'sam@acme.test' }))) as {
      id: string;
    }[];
    expect(found.map((f) => f.id)).toEqual([threadId]);
    const thread = JSON.parse(text(await call('get_thread', { id: threadId }))) as {
      messages: unknown[];
    };
    expect(thread.messages).toHaveLength(1);

    expect((await call('label_thread', { id: threadId, label: 'interview' })).isError).toBeFalsy();
    expect(mail.labels.get(threadId)).toEqual(['applied', 'interview']);
    // Only the guide's four labels exist.
    const odd = await call('label_thread', { id: threadId, label: 'spam' });
    expect(odd.isError).toBe(true);
    const missing = await call('get_thread', { id: 'nope' });
    expect(missing.isError).toBe(true);
  });

  it('the handlers refuse the same way when called directly', async () => {
    const { draftId } = await seedDrafted(false);
    const tools = createMailTools({ db: () => t.db, mail: () => mail, now: () => NOW, env: {} });
    const result = await tools.send_draft({ draft_id: draftId });
    expect(result.isError).toBe(true);
    expect(mail.sent).toEqual([]);
  });
});
