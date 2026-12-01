// An in-memory MailProvider for tests. Nothing here talks to Gmail.
import type { DraftInput, MailMessage, MailProvider, Thread } from './types';

export interface SentMail extends DraftInput {
  draftId: string;
  messageId: string;
  threadId: string;
}

export interface FakeMail extends MailProvider {
  drafts: Map<string, DraftInput>;
  sent: SentMail[];
  threads: Map<string, Thread>;
  /** Labels per thread id. */
  labels: Map<string, string[]>;
  /** Puts a message from someone else into a thread, as if it had arrived. */
  receive(
    threadId: string,
    message: {
      from: string;
      subject?: string;
      body?: string;
      headers?: Record<string, string>;
      date?: Date;
    },
  ): void;
  /** Makes the next sendDraft() throw, like a Gmail outage. */
  failNextSend(error?: Error): void;
}

export function fakeMail(options: { me?: string } = {}): FakeMail {
  const me = options.me ?? 'me@owner.test';
  let counter = 0;
  const next = (prefix: string) => `${prefix}-${(counter += 1)}`;
  let sendFailure: Error | null = null;

  const mail: FakeMail = {
    drafts: new Map(),
    sent: [],
    threads: new Map(),
    labels: new Map(),

    async createDraft(input) {
      const draftId = next('draft');
      mail.drafts.set(draftId, { ...input });
      return { draftId, threadId: input.threadId };
    },

    async sendDraft(draftId) {
      if (sendFailure) {
        const error = sendFailure;
        sendFailure = null;
        throw error;
      }
      const draft = mail.drafts.get(draftId);
      if (!draft) throw new Error(`fakeMail: no draft ${draftId}`);
      mail.drafts.delete(draftId);
      const messageId = next('msg');
      const threadId = draft.threadId ?? next('thread');
      const thread = mail.threads.get(threadId) ?? { id: threadId, messages: [] };
      const message: MailMessage = {
        id: messageId,
        from: me,
        to: draft.to,
        subject: draft.subject,
        date: null,
        snippet: draft.body.slice(0, 100),
        body: draft.body,
        sentByMe: true,
        headers: {},
      };
      thread.messages.push(message);
      mail.threads.set(threadId, thread);
      mail.sent.push({ ...draft, draftId, messageId, threadId });
      return { messageId, threadId };
    },

    async searchThreads(query) {
      const q = query.toLowerCase();
      return [...mail.threads.values()]
        .filter((t) =>
          t.messages.some((m) =>
            `${m.from} ${m.to} ${m.subject} ${m.body}`.toLowerCase().includes(q),
          ),
        )
        .map((t) => ({ id: t.id, snippet: t.messages.at(-1)?.snippet ?? '' }));
    },

    async getThread(id) {
      const thread = mail.threads.get(id);
      if (!thread) throw new Error(`fakeMail: no thread ${id}`);
      return { id, messages: [...thread.messages] };
    },

    async labelThread(id, label) {
      const labels = mail.labels.get(id) ?? [];
      if (!labels.includes(label)) labels.push(label);
      mail.labels.set(id, labels);
    },

    receive(threadId, message) {
      const thread = mail.threads.get(threadId) ?? { id: threadId, messages: [] };
      const body = message.body ?? '';
      thread.messages.push({
        id: next('msg'),
        from: message.from,
        to: me,
        subject: message.subject ?? 'Re:',
        date: message.date ?? null,
        snippet: body.slice(0, 100),
        body,
        sentByMe: false,
        headers: message.headers ?? {},
      });
      mail.threads.set(threadId, thread);
    },

    failNextSend(error = new Error('fakeMail: send failed')) {
      sendFailure = error;
    },
  };
  return mail;
}
