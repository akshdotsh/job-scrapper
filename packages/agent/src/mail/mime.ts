// RFC 2822 messages for the Gmail API: plain text, optionally one PDF as multipart/mixed.
import { randomBytes } from 'node:crypto';

export interface RawMessageInput {
  to: string;
  /** Optional: Gmail fills in the account's own address when it is missing. */
  from?: string;
  subject: string;
  body: string;
  attachment?: { filename: string; content: Uint8Array; contentType?: string };
  /** Message-ID of the message being answered. */
  inReplyTo?: string;
  references?: string;
  /** For tests: a fixed multipart boundary. */
  boundary?: string;
}

const CRLF = '\r\n';

/** Header values must stay on one line: a line break would let a value add headers. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function isAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

/** RFC 2047 encoded-words for non-ASCII header text, split so each stays under 75 characters. */
export function encodeHeaderText(text: string): string {
  const clean = headerValue(text);
  if (isAscii(clean)) return clean;
  const words: string[] = [];
  let chunk = '';
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words
    .map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`)
    .join(`${CRLF} `);
}

function wrap76(base64: string): string {
  return base64.match(/.{1,76}/g)?.join(CRLF) ?? '';
}

function textPart(body: string): string[] {
  const normalised = body.replace(/\r\n|\r|\n/g, CRLF);
  const lines = normalised.split(CRLF);
  const sevenBit = lines.every((line) => line.length <= 990 && /^[\t\x20-\x7e]*$/.test(line));
  return sevenBit
    ? [
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        normalised,
      ]
    : [
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrap76(Buffer.from(normalised, 'utf8').toString('base64')),
      ];
}

/** The message as text, CRLF line endings. */
export function buildMimeMessage(input: RawMessageInput): string {
  const headers = [`To: ${headerValue(input.to)}`];
  if (input.from) headers.push(`From: ${headerValue(input.from)}`);
  headers.push(`Subject: ${encodeHeaderText(input.subject)}`);
  if (input.inReplyTo) headers.push(`In-Reply-To: ${headerValue(input.inReplyTo)}`);
  const references = input.references ?? input.inReplyTo;
  if (references) headers.push(`References: ${headerValue(references)}`);
  headers.push('MIME-Version: 1.0');

  if (!input.attachment) return [...headers, ...textPart(input.body)].join(CRLF) + CRLF;

  const boundary = input.boundary ?? `=_branchroles_${randomBytes(12).toString('hex')}`;
  const filename = headerValue(input.attachment.filename).replace(/["\\]/g, '_');
  const safeName = isAscii(filename) ? filename : 'attachment.pdf';
  const type = input.attachment.contentType ?? 'application/pdf';
  return (
    [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      ...textPart(input.body),
      `--${boundary}`,
      `Content-Type: ${type}; name="${safeName}"`,
      `Content-Disposition: attachment; filename="${safeName}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(Buffer.from(input.attachment.content).toString('base64')),
      `--${boundary}--`,
    ].join(CRLF) + CRLF
  );
}

/** What the Gmail API takes as `raw`: the whole message, base64url without padding. */
export function buildRawMessage(input: RawMessageInput): string {
  return Buffer.from(buildMimeMessage(input), 'utf8').toString('base64url');
}
