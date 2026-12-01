// Description HTML to safe HTML and plain text, with emails and phone numbers taken out
// (GUIDE "Legal and good-citizen rules": no personal data on pages).
import * as cheerio from 'cheerio';
import sanitizeHtml from 'sanitize-html';

export interface SanitizedDescription {
  html: string;
  text: string;
  /** Lower-cased, de-duplicated addresses found in the text or in mailto links. */
  contactEmails: string[];
}

const REMOVED = '[removed]';
// Plain text may hold "<" and ">" too, so only real tag names mark the input as HTML.
const HTML_TAG =
  /<\/?(?:p|div|br|ul|ol|li|h[1-6]|span|a|strong|b|em|i|u|table|tr|td|section|article|img|script|style|html|body|font|blockquote|pre|hr)\b[^>]*>/i;

// Containers become <div> first so their block structure survives; divs are then turned into
// paragraphs or unwrapped, so the output holds only the tags the contract allows.
const BLOCK_AS_DIV = [
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'blockquote',
  'pre',
  'tr',
  'td',
  'th',
  'dd',
  'dt',
  'figure',
  'figcaption',
  'address',
  'details',
  'summary',
  'center',
  'form',
  'fieldset',
];
const BLOCK_CHILDREN = 'p,div,ul,ol,li,h1,h2,h3,h4,h5,h6';
const BLOCK_TAGS = new Set(['p', 'div', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

// Lengths are bounded so a long run of text without an "@" cannot make matching slow.
const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}/g;
const OBFUSCATED_EMAIL =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})\s*(?:\[at\]|\(at\))\s*([A-Za-z0-9-]{1,63}(?:\s*(?:\[dot\]|\(dot\)|\.)\s*[A-Za-z0-9-]{1,63}){1,4})\b/gi;
const OBFUSCATED_HINT = /\[at\]|\(at\)/i;
// "logo@2x.png" has the shape of an address but is a file name.
const FILE_TLDS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'css',
  'js',
  'json',
  'html',
]);
const NO_REPLY = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)/;

// Phone shapes. Each needs separators or a leading +, and 9 to 15 digits (8 with a +), so
// salary figures, years and zip codes are left alone.
const PHONE_PATTERNS: RegExp[] = [
  // +1 (415) 555-0100, +44 20 7946 0958, +91-9876543210
  /(?<![\w+])\+\d{1,3}[\s.-]?(?:\(\d{1,5}\)|\d{1,5})(?:[\s.-]?\d{2,10}){1,4}(?!\d)/g,
  // (415) 555-0100, 415-555-0100, 1-800-555-0100
  /(?<![\w$€£₹.,/-])(?:1[\s.-])?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\w-])/g,
  // 020 7946 0958, 030 1234 5678, 06 12 34 56 78
  /(?<![\w$€£₹.,/-])0\d{1,4}(?:[\s/-]\d{2,8}){1,4}(?![\w-])/g,
  // 98765 43210
  /(?<![\w$€£₹.,/-])[6-9]\d{4}[\s-]\d{5}(?![\w-])/g,
];
// A bare 10-digit number is a phone only when the words before it say so.
const BARE_PHONE =
  /((?:\b(?:call|phone|mobile|mob|tel|telephone|whatsapp|contact|cell)\b[^\d\n]{0,20}))(\d{10,12})(?!\d)/gi;

function digitCount(text: string): number {
  return text.replace(/\D/g, '').length;
}

function looksLikePhone(match: string): boolean {
  const digits = digitCount(match);
  if (match.trim().startsWith('+')) return digits >= 8 && digits <= 15;
  if (digits < 9 || digits > 15) return false;
  // "60000-90000" is a salary range, not a phone number.
  if (/^\d{5}-\d{5}$/.test(match) && /00-|00$/.test(match)) return false;
  return true;
}

/** Removes emails and phone numbers from one piece of text, collecting the emails. */
export function scrubPersonalData(text: string, emails: Set<string>): string {
  let out = text;
  if (out.includes('@')) {
    out = out.replace(EMAIL, (match) => {
      const tld = match.slice(match.lastIndexOf('.') + 1).toLowerCase();
      if (FILE_TLDS.has(tld)) return match;
      emails.add(match.toLowerCase());
      return REMOVED;
    });
  }
  if (OBFUSCATED_HINT.test(out)) {
    out = out.replace(OBFUSCATED_EMAIL, (_match, local: string, domain: string) => {
      const host = domain.replace(/\s*(?:\[dot\]|\(dot\)|\.)\s*/gi, '.');
      emails.add(`${local}@${host}`.toLowerCase());
      return REMOVED;
    });
  }
  if (!/\d/.test(out)) return out;
  for (const pattern of PHONE_PATTERNS) {
    out = out.replace(pattern, (match) => (looksLikePhone(match) ? REMOVED : match));
  }
  return out.replace(BARE_PHONE, (_match, lead: string) => `${lead}${REMOVED}`);
}

function plainTextToHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escape(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/** The part of cheerio's DOM nodes this file touches (its node types are not re-exported). */
interface DomNode {
  type: string;
  data?: string;
  tagName?: string;
  children?: DomNode[];
}

function collectText(node: DomNode, out: string[]): void {
  if (node.type === 'text') {
    out.push(node.data ?? '');
    return;
  }
  if (node.type !== 'tag' || !node.tagName) return;
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') {
    out.push('\n');
    return;
  }
  const block = BLOCK_TAGS.has(tag);
  if (tag === 'li') out.push('\n- ');
  else if (block) out.push('\n');
  for (const child of node.children ?? []) collectText(child, out);
  if (block || tag === 'li') out.push('\n');
}

function tidyLines(text: string): string {
  const lines: string[] = [];
  let pendingBullet = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    // A list item whose text sits in a nested paragraph arrives as "-" then the text.
    if (line === '-') {
      pendingBullet = true;
      continue;
    }
    lines.push(pendingBullet && !line.startsWith('- ') ? `- ${line}` : line);
    pendingBullet = false;
  }
  return lines.join('\n');
}

export function sanitizeDescription(input: string): SanitizedDescription {
  const emails = new Set<string>();
  const source = HTML_TAG.test(input) ? input : plainTextToHtml(input);

  const safe = sanitizeHtml(source, {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'div',
      'ul',
      'ol',
      'li',
      'a',
      'b',
      'strong',
      'i',
      'em',
      'br',
    ],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: [
      'script',
      'style',
      'textarea',
      'option',
      'select',
      'noscript',
      'iframe',
      'object',
      'embed',
      'svg',
      'math',
      'template',
      'head',
      'title',
      'button',
      'video',
      'audio',
      'canvas',
    ],
    transformTags: Object.fromEntries(BLOCK_AS_DIV.map((tag) => [tag, 'div'])),
  });

  const $ = cheerio.load(safe, null, false);

  $('a').each((_i, el) => {
    const link = $(el);
    const href = (link.attr('href') ?? '').trim();
    if (/^mailto:/i.test(href)) {
      const address = decodeURIComponentSafe(href.slice(7).split('?')[0] ?? '');
      scrubPersonalData(address, emails);
      link.replaceWith(link.contents());
    } else if (!/^https?:\/\//i.test(href)) {
      link.replaceWith(link.contents());
    } else {
      link.attr('rel', 'nofollow noopener');
    }
  });

  const scrubNode = (node: DomNode): void => {
    if (node.type === 'text') {
      node.data = scrubPersonalData((node.data ?? '').replace(/[^\S \n\r\t]/g, ' '), emails);
    } else {
      for (const child of node.children ?? []) scrubNode(child);
    }
  };
  for (const node of $.root().contents().toArray()) scrubNode(node);

  // Deepest first, so an inner div is already a paragraph when its parent is looked at.
  for (const el of $('div').toArray().reverse()) {
    const div = $(el);
    if (div.children(BLOCK_CHILDREN).length > 0) div.replaceWith(div.contents());
    else el.tagName = 'p';
  }

  for (const el of $('p,li,ul,ol,h1,h2,h3,h4,h5,h6,a,b,strong,i,em').toArray().reverse()) {
    if ($(el).text().trim() === '') $(el).remove();
  }

  const html = ($.root().html() ?? '').replace(/\n{2,}/g, '\n').trim();
  const parts: string[] = [];
  for (const node of $.root().contents().toArray()) collectText(node, parts);

  return {
    html,
    text: tidyLines(parts.join('')),
    contactEmails: [...emails].filter((e) => !NO_REPLY.test(e)),
  };
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
