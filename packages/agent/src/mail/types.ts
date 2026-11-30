// The mailbox as the agent sees it. Gmail implements it (gmail.ts); tests use fakeMail().
// A MailProvider can send whatever it is handed: the rules live in send.ts, and
// sendWithRules() there is the only code that may call sendDraft().

export interface DraftInput {
  to: string;
  subject: string;
  /** Plain text. */
  body: string;
  /** A PDF to attach (the resume). */
  attachmentPath?: string;
  /** File name shown to the reader. Defaults to the file's own name. */
  attachmentName?: string;
  /** Reply inside this thread (follow-ups): sets threadId, In-Reply-To and References. */
  threadId?: string;
}

export interface MailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  date: Date | null;
  snippet: string;
  /** The plain-text body, or the snippet when the message has no text part. */
  body: string;
  /** True for messages sent from this mailbox. */
  sentByMe: boolean;
  /** Lower-cased header names. Includes what is needed to spot bounces and auto-replies. */
  headers: Record<string, string>;
}

export interface ThreadSummary {
  id: string;
  snippet: string;
}

export interface Thread {
  id: string;
  messages: MailMessage[];
}

export interface MailProvider {
  createDraft(input: DraftInput): Promise<{ draftId: string; threadId?: string }>;
  sendDraft(draftId: string): Promise<{ messageId: string; threadId: string }>;
  searchThreads(query: string): Promise<ThreadSummary[]>;
  getThread(id: string): Promise<Thread>;
  labelThread(id: string, label: string): Promise<void>;
}

/** Thread labels from the guide. */
export const THREAD_LABELS = ['applied', 'replied', 'interview', 'rejected'] as const;
export type ThreadLabel = (typeof THREAD_LABELS)[number];
