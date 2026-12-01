// Finding who to email: the ladder from docs/GUIDE.md "Finding who to email". Stop at the first
// hit and store where each contact came from. No LinkedIn, Indeed, Naukri or any people
// database, and no guessed address is ever stored unless a verifier confirmed it.
// Contact emails never go to logs.
import * as cheerio from 'cheerio';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  companies,
  contacts,
  suppression,
  type Company,
  type Contact,
  type Db,
  type Job,
} from '@branchroles/db';
import type { PageFetcher } from './claude-types';

export interface EmailVerifier {
  verify(email: string): Promise<'valid' | 'invalid' | 'unknown'>;
}

export interface ContactDeps {
  pages: PageFetcher;
  /** Step 4 is skipped without one. */
  verifier?: EmailVerifier;
}

export type ContactJob = Pick<Job, 'id' | 'companyId' | 'descriptionText'>;

/** Recruiting mailboxes, best first. Only these local parts are taken from company pages. */
export const RECRUITING_LOCAL_PARTS = [
  'careers',
  'jobs',
  'hr',
  'talent',
  'recruiting',
  'hiring',
  'people',
] as const;

/** At most four page fetches per company. */
const COMPANY_PAGES = ['/careers', '/contact', '/team', '/about'];

const EMAIL = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/gi;

const lower = (email: string) => email.trim().toLowerCase();

export function isEmail(value: string): boolean {
  return /^[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(value.trim());
}

// ---------------------------------------------------------------------------------------------
// Step 2: a named hiring manager in the posting. Gives a name only; it feeds step 4.

// Words that look like a capitalised name but are job titles or section headings.
const NOT_A_NAME = new Set(
  (
    'head vice president director chief officer engineering manager lead senior junior staff ' +
    'principal product founder cofounder team our the technology technical design marketing sales ' +
    'operations data software people talent hiring global regional general country program project ' +
    'customer success finance human resources platform infrastructure security growth business ' +
    'development research science machine learning analytics quality support solutions account ' +
    'executive partner associate managing group area location department about role company ' +
    'who what you your we this that and for with requirements responsibilities benefits salary ' +
    'remote hybrid office full part time experience skills apply'
  ).split(' '),
);

// Jane, Mary-Ann, O'Neil
const NAME_WORD = "(?:[A-Z][a-z]+|[A-Z]['’][A-Z][a-z]+)(?:-[A-Z][a-z]+)?";
const NAME = `(${NAME_WORD}(?:[ \\t]+${NAME_WORD}){1,2})`;
const ROLE = '([A-Z][A-Za-z&/ ]{1,50}?)';

const MANAGER_PATTERNS: { re: RegExp; name: number; role?: number }[] = [
  // "Hiring manager: Jane Doe"
  { re: new RegExp(`[Hh]iring [Mm]anager[ \\t]*(?:is|:|-|–|—)[ \\t]*${NAME}`), name: 1 },
  // "you will report to Jane Doe, VP Engineering"
  {
    re: new RegExp(
      `[Rr]eport(?:s|ing)?(?:[ \\t]+directly)?[ \\t]+to[ \\t]+${NAME}[ \\t]*(?:,|\\()[ \\t]*(?:our[ \\t]+|the[ \\t]+)?${ROLE}(?=[.;,)\\n]|$)`,
      'm',
    ),
    name: 1,
    role: 2,
  },
  // "reporting to our CTO, Jane Doe"
  {
    re: new RegExp(
      `[Rr]eport(?:s|ing)?(?:[ \\t]+directly)?[ \\t]+to[ \\t]+(?:our|the)[ \\t]+([A-Za-z&/ ]{2,50}?),[ \\t]*${NAME}`,
    ),
    name: 2,
    role: 1,
  },
];

export interface NamedPerson {
  name: string;
  role: string | null;
}

/** Conservative on purpose: when the text is not clearly a person's name, returns null. */
export function extractHiringManager(descriptionText: string): NamedPerson | null {
  for (const pattern of MANAGER_PATTERNS) {
    const match = pattern.re.exec(descriptionText);
    if (!match) continue;
    const tokens = (match[pattern.name] ?? '').split(/[ \t]+/);
    const stop = tokens.findIndex((t) => NOT_A_NAME.has(t.toLowerCase()));
    const kept = stop === -1 ? tokens : tokens.slice(0, stop);
    if (kept.length < 2) continue;
    const role = pattern.role ? (match[pattern.role] ?? '').trim() : '';
    return { name: kept.join(' '), role: role === '' ? null : role };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Step 3: recruiting addresses published on the company's own pages.

export function companyDomain(company: Pick<Company, 'domain' | 'website'>): string | null {
  const strip = (host: string) => host.toLowerCase().replace(/^www\./, '');
  if (company.domain) return strip(company.domain.trim());
  if (!company.website) return null;
  try {
    return strip(new URL(company.website).hostname);
  } catch {
    return null;
  }
}

function companyOrigin(company: Pick<Company, 'domain' | 'website'>): string | null {
  if (company.website) {
    try {
      const url = new URL(company.website);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // fall through to the domain
    }
  }
  const domain = companyDomain(company);
  return domain ? `https://${domain}` : null;
}

/** Recruiting addresses on the company's own domain found in a page, best first. */
export function recruitingEmailsInPage(html: string, domain: string): string[] {
  const $ = cheerio.load(html);
  const found = new Set<string>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!/^mailto:/i.test(href)) return;
    const target = href.slice('mailto:'.length).split('?')[0] ?? '';
    let decoded = target;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      // keep the raw value
    }
    for (const part of decoded.split(/[,;]/)) if (isEmail(part)) found.add(lower(part));
  });
  $('script, style, noscript').remove();
  for (const match of $.root().text().matchAll(EMAIL)) found.add(lower(match[0]));

  const locals: readonly string[] = RECRUITING_LOCAL_PARTS;
  return [...found]
    .filter((email) => {
      const [local = '', host = ''] = email.split('@');
      return locals.includes(local) && (host === domain || host.endsWith(`.${domain}`));
    })
    .sort((a, b) => locals.indexOf(a.split('@')[0] ?? '') - locals.indexOf(b.split('@')[0] ?? ''));
}

// ---------------------------------------------------------------------------------------------
// Step 4: likely addresses for a named person, confirmed by a verifier before anything is kept.

function asciiLetters(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

/** first@, first.last@, flast@ */
export function emailPatterns(name: string, domain: string): string[] {
  const parts = name.trim().split(/\s+/).map(asciiLetters).filter(Boolean);
  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : undefined;
  if (!first || !last) return [];
  return [`${first}@${domain}`, `${first}.${last}@${domain}`, `${first[0]}${last}@${domain}`];
}

const hunterResponse = z.object({ data: z.object({ status: z.string() }) });

/**
 * Hunter's email-verifier API. Returns undefined without HUNTER_API_KEY, which skips step 4.
 * Only Hunter's "valid" counts: accept_all, webmail, disposable and unknown are all 'unknown'.
 */
export function createHunterVerifier(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): EmailVerifier | undefined {
  const key = env.HUNTER_API_KEY?.trim();
  if (!key) return undefined;
  return {
    async verify(email) {
      // The key goes in a header so it never appears in a URL.
      const response = await fetchImpl(
        `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}`,
        { headers: { 'X-API-KEY': key, accept: 'application/json' } },
      );
      // 202 means Hunter is still checking; anything else that is not 200 is an error.
      if (response.status !== 200) return 'unknown';
      const parsed = hunterResponse.safeParse(await response.json());
      if (!parsed.success) return 'unknown';
      const status = parsed.data.data.status;
      return status === 'valid' ? 'valid' : status === 'invalid' ? 'invalid' : 'unknown';
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The ladder.

async function suppressedAmong(db: Db, emails: string[]): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  const rows = await db
    .select({ email: suppression.email })
    .from(suppression)
    .where(inArray(sql`lower(${suppression.email})`, emails.map(lower)));
  return new Set(rows.map((r) => lower(r.email)));
}

export async function isSuppressed(db: Db, email: string): Promise<boolean> {
  return (await suppressedAmong(db, [email])).has(lower(email));
}

async function markVerified(db: Db, contact: Contact): Promise<Contact> {
  if (contact.verified) return contact;
  await db.update(contacts).set({ verified: true }).where(eq(contacts.id, contact.id));
  return { ...contact, verified: true };
}

async function storeContact(
  db: Db,
  values: Pick<Contact, 'companyId' | 'email' | 'source'> & {
    name?: string | null;
    role?: string | null;
  },
): Promise<Contact | null> {
  const [row] = await db
    .insert(contacts)
    .values({ ...values, email: lower(values.email), verified: true })
    .onConflictDoUpdate({ target: [contacts.companyId, contacts.email], set: { verified: true } })
    .returning();
  return row ?? null;
}

/** Contacts already stored for the company that may be emailed, newest first. */
async function usableStoredContacts(db: Db, companyId: number): Promise<Contact[]> {
  const rows = await db
    .select()
    .from(contacts)
    .where(eq(contacts.companyId, companyId))
    .orderBy(desc(contacts.id));
  const blocked = await suppressedAmong(
    db,
    rows.map((r) => r.email),
  );
  return rows.filter((r) => !blocked.has(lower(r.email)));
}

function pickStored(
  stored: Contact[],
  job: ContactJob,
  manager: NamedPerson | null,
): Contact | null {
  // A contact the owner pasted always wins.
  const manual = stored.find((c) => c.source === 'manual');
  if (manual) return manual;

  // Step 1: emails the employer published in a posting. Prefer the one in this posting.
  const posted = stored.filter((c) => c.source === 'posting');
  const text = job.descriptionText.toLowerCase();
  const fromPosting = posted.find((c) => text.includes(lower(c.email))) ?? posted[0];
  if (fromPosting) return fromPosting;

  const manager_ = stored.find((c) => c.source === 'hiring_manager' && c.verified);
  if (manager_) return manager_;

  // Step 3 results from an earlier run, so the pages are not fetched again.
  const locals: readonly string[] = RECRUITING_LOCAL_PARTS;
  const rank = (c: Contact) => {
    const i = locals.indexOf(lower(c.email).split('@')[0] ?? '');
    return i === -1 ? locals.length : i;
  };
  const fromPage = stored
    .filter((c) => c.source === 'company_page')
    .sort((a, b) => rank(a) - rank(b))[0];
  if (fromPage) return fromPage;

  // A verified pattern contact is reused only for the same named person.
  if (manager) {
    const sameName = stored.find(
      (c) =>
        c.source === 'pattern_verified' &&
        c.verified &&
        c.name?.trim().toLowerCase() === manager.name.toLowerCase(),
    );
    if (sameName) return sameName;
  }
  return null;
}

/** The ladder without any network work: only contacts already in the database. */
export async function findStoredContact(db: Db, job: ContactJob): Promise<Contact | null> {
  const stored = await usableStoredContacts(db, job.companyId);
  const picked = pickStored(stored, job, extractHiringManager(job.descriptionText));
  // Manual, posting and company-page contacts are verified by definition: a person or the
  // employer published them.
  return picked ? markVerified(db, picked) : null;
}

/**
 * Works down the ladder and returns the first contact found, or null (the application then
 * goes through the form only). Every contact returned is verified.
 */
export async function findContact(
  db: Db,
  deps: ContactDeps,
  job: ContactJob,
): Promise<Contact | null> {
  const stored = await findStoredContact(db, job);
  if (stored) return stored;

  const [company] = await db.select().from(companies).where(eq(companies.id, job.companyId));
  if (!company) return null;
  const domain = companyDomain(company);
  const origin = companyOrigin(company);
  if (!domain) return null;

  // Step 3: the company's own careers, contact, team and about pages.
  if (origin) {
    for (const path of COMPANY_PAGES) {
      let page: { status: number; text: string };
      try {
        page = await deps.pages.get(`${origin}${path}`);
      } catch {
        // A 403/429 stop or a network failure: leave this company's pages alone for now.
        break;
      }
      if (page.status !== 200 || !page.text) continue;
      const emails = recruitingEmailsInPage(page.text, domain);
      const blocked = await suppressedAmong(db, emails);
      const allowed = emails.filter((email) => !blocked.has(email));
      let best: Contact | null = null;
      for (const email of allowed) {
        const row = await storeContact(db, {
          companyId: company.id,
          email,
          source: 'company_page',
        });
        best ??= row;
      }
      if (best) return best;
    }
  }

  // Step 4: a named person plus a verifier. An unconfirmed guess is never stored or returned.
  const manager = extractHiringManager(job.descriptionText);
  if (manager && deps.verifier) {
    const guesses = emailPatterns(manager.name, domain);
    const blocked = await suppressedAmong(db, guesses);
    for (const guess of guesses) {
      if (blocked.has(guess)) continue;
      let verdict: 'valid' | 'invalid' | 'unknown';
      try {
        verdict = await deps.verifier.verify(guess);
      } catch {
        verdict = 'unknown';
      }
      if (verdict !== 'valid') continue;
      return storeContact(db, {
        companyId: company.id,
        email: guess,
        source: 'pattern_verified',
        name: manager.name,
        role: manager.role,
      });
    }
  }
  return null;
}
