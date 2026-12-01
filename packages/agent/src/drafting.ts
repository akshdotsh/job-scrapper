// `pnpm worker draft`: for each queued application find a contact, then research, draft and
// check (docs/GUIDE.md "Writing with the Claude API"). The content rules that matter are
// checked here in code as well as asked for in the prompt.
import { existsSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  applications,
  companies,
  jobs,
  type Company,
  type Contact,
  type Db,
  type Job,
} from '@branchroles/db';
import type { ClaudeClient, PageFetcher } from './claude-types';
import { companyDomain, findContact, findStoredContact, type EmailVerifier } from './contacts';
import { defaultLog, excerpt, profileBlock, sampleEmailsBlock, type Log } from './context';
import { createDraftForApplication } from './mail/send';
import type { MailProvider } from './mail/types';
import type { ProfileData } from './profile';
import { loadProfile } from './profile-store';

export const MAX_BODY_WORDS = 130;
export const OPT_OUT_LINE = "If you'd rather I didn't follow up, just say so and I won't.";
export const NO_CONTACT_QUESTION = 'No contact found: apply through the form or paste a contact';

type Env = Record<string, string | undefined>;

// ---------------------------------------------------------------------------------------------
// Rules checked in code.

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

const MARKUP: { re: RegExp; what: string }[] = [
  { re: /<\/?[a-z][^>]*>/i, what: 'HTML tags' },
  { re: /\*\*|__/, what: 'markdown bold' },
  { re: /^#{1,6}\s/m, what: 'markdown headings' },
  { re: /`/, what: 'backticks' },
  { re: /\[[^\]]+\]\([^)]+\)/, what: 'markdown links' },
];

const FOLLOW_UP_WORDS =
  /follow(?:ing)?[\s-]?up|write (?:to you )?again|email (?:you )?again|contact (?:you )?again|hear from me/i;
const OPT_OUT_WORDS = /n['’]t\b|\bnot\b|\bno\b|\bstop\b|\brather\b|\bprefer\b|\bopt out\b/i;

/** True for a line that tells the reader they can ask not to be followed up. */
export function isOptOutLine(line: string): boolean {
  return FOLLOW_UP_WORDS.test(line) && OPT_OUT_WORDS.test(line);
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * What is wrong with a draft, by the rules that do not need a model: at most 130 words, plain
 * text, and a close with the owner's real name and a line offering not to be followed up.
 * Empty when the draft is acceptable.
 */
export function draftProblems(
  draft: { subject: string; body: string },
  fullName: string,
): string[] {
  const problems: string[] = [];
  const subject = draft.subject.trim();
  if (subject === '' || /[\r\n]/.test(subject))
    problems.push('The subject must be one non-empty line.');

  const words = countWords(draft.body);
  if (words === 0) problems.push('The body is empty.');
  if (words > MAX_BODY_WORDS) {
    problems.push(
      `The body is ${words} words; the limit is ${MAX_BODY_WORDS} including the sign-off.`,
    );
  }
  for (const { re, what } of MARKUP) {
    if (re.test(draft.body) || re.test(subject))
      problems.push(`Plain text only: remove the ${what}.`);
  }

  const lines = draft.body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.slice(-4).some((line) => plain(line) === plain(fullName))) {
    problems.push(`The email must end with the name "${fullName}" on its own line.`);
  }
  if (!lines.slice(-5).some(isOptOutLine)) {
    problems.push(
      `The close must include one line telling the reader they can ask not to be followed up, such as: "${OPT_OUT_LINE}"`,
    );
  }
  return problems;
}

/** AUTO_SEND_MIN_SCORE as a number, or null. Unset (the default) means nothing is auto-approved. */
export function autoSendMinScore(env: Env = process.env): number | null {
  const raw = env.AUTO_SEND_MIN_SCORE?.trim();
  if (!raw || !/^\d+(\.\d+)?$/.test(raw)) return null;
  return Number(raw);
}

// ---------------------------------------------------------------------------------------------
// The three calls.

export const researchSchema = z.object({ facts: z.array(z.string()) });
export const draftSchema = z.object({
  subject: z.string(),
  body: z.string(),
  factsUsed: z.array(z.string()),
});
export const checkSchema = z.object({
  claimsTraceable: z.boolean(),
  specificHook: z.boolean(),
  oneClearAsk: z.boolean(),
  noFlatteryFiller: z.boolean(),
  reasons: z.array(z.string()),
});
export const followupSchema = z.object({ body: z.string() });
export type EmailDraft = z.infer<typeof draftSchema>;

const RESEARCH_SYSTEM = `You read a company's about page and one of its job postings, and pick up to three specific facts an applicant could mention in a short email to show they looked at this company.

Rules:
- Every fact must be stated in the text you are given. Add nothing from memory.
- Prefer concrete things: what the product does and for whom, a recent launch, a number, how the team says it works, something this posting says about the role.
- No generic praise and nothing that would be true of most companies.
- One sentence per fact. If the text holds fewer than three such facts, return fewer.`;

const DRAFT_SYSTEM = `You write one short job-application email from the candidate to a contact at a company, in the candidate's own voice.

Rules:
- State only facts about the candidate that are written in the candidate profile. Never invent or stretch experience, skills, numbers, employers or titles. If the profile has no fact for a point, leave the point out.
- Facts about the company come only from the research facts and the job posting you are given.
- Plain text only: no markdown, no HTML, no emoji.
- The whole body, sign-off included, is at most ${MAX_BODY_WORDS} words. Aim for 90 to 120.
- Open with one specific hook about this company or role. No flattery and no filler such as "I hope this finds you well" or "I am excited to apply".
- In one or two sentences say why the candidate fits, using the most relevant profile facts, with numbers where the profile has them.
- Make exactly one clear ask.
- Follow the note about the resume in the request.
- Close with two lines, each on its own line: first a line telling the reader they can ask not to be followed up (for example: "${OPT_OUT_LINE}"), then the candidate's full name exactly as written in the profile, as the last line.
- The subject is short and specific to the role.

Return the subject, the body, and factsUsed: the profile facts the body relies on, each quoted from the profile.`;

const CHECK_SYSTEM = `You check a draft job-application email before the candidate sends it. Answer four questions with true or false.

- claimsTraceable: every statement about the candidate (experience, skills, numbers, employers, projects) is supported by the candidate profile. One unsupported claim makes this false.
- specificHook: the email has one specific hook about this company or role, supported by the research facts or the posting, that could not be pasted into an email to another company.
- oneClearAsk: the email makes exactly one clear ask.
- noFlatteryFiller: the email has no flattery and no filler phrases.

reasons: for each false answer, one short sentence saying what to fix and quoting the words at fault. Empty when all four are true.`;

const FOLLOWUP_SYSTEM = `You write one short follow-up to a job-application email the candidate sent at least five working days ago and got no answer to. It is sent as a reply in the same thread, and it is the only follow-up there will ever be.

Rules:
- Plain text only. At most 60 words including the sign-off.
- Do not repeat the first email. Add one useful line at most, using only facts written in the candidate profile.
- No guilt, no flattery, no "just bumping this".
- Make exactly one clear ask.
- Close with two lines, each on its own line: first a line saying you will not follow up again after this (for example: "I won't follow up again after this."), then the candidate's full name exactly as written in the profile, as the last line.`;

function pageText(html: string, maxChars: number): string {
  const $ = cheerio.load(html);
  $('script, style, noscript, nav, footer').remove();
  return excerpt($.root().text(), maxChars);
}

function postingBlock(
  job: Pick<Job, 'title' | 'locationText' | 'descriptionText'>,
  company: Pick<Company, 'name'>,
) {
  return [
    `Company: ${company.name}`,
    `Role: ${job.title}`,
    `Location: ${job.locationText ?? 'not stated'}`,
    `Posting: ${excerpt(job.descriptionText, 4000)}`,
  ].join('\n');
}

async function aboutPageText(pages: PageFetcher, company: Company): Promise<string> {
  const domain = companyDomain(company);
  if (!domain) return '';
  let origin = `https://${domain}`;
  try {
    if (company.website) origin = new URL(company.website).origin;
  } catch {
    // keep the domain
  }
  try {
    const page = await pages.get(`${origin}/about`);
    return page.status === 200 ? pageText(page.text, 6000) : '';
  } catch {
    return '';
  }
}

export interface DraftOutcome {
  ok: boolean;
  draft: EmailDraft | null;
  /** Why the last attempt failed. Empty when ok. */
  problems: string[];
}

interface DraftInputs {
  job: Pick<Job, 'title' | 'locationText' | 'descriptionText'>;
  company: Pick<Company, 'name'>;
  contact: Pick<Contact, 'name' | 'role'>;
  facts: string[];
  profile: ProfileData;
  resumeAttached: boolean;
}

/** Draft, check in code, check with the model; one redraft with the reasons, then give up. */
export async function draftAndCheck(
  claude: ClaudeClient,
  input: DraftInputs,
): Promise<DraftOutcome> {
  const { profile } = input;
  const profileText = profileBlock(profile.profile);
  const posting = postingBlock(input.job, input.company);
  const facts =
    input.facts.length > 0 ? input.facts.map((f) => `- ${f}`).join('\n') : '(none found)';
  const reader = input.contact.name
    ? `${input.contact.name}${input.contact.role ? `, ${input.contact.role}` : ''}`
    : 'the hiring team (no name known: use a neutral greeting)';
  const resume = input.resumeAttached
    ? 'The resume PDF is attached to this email: say so in a few words.'
    : 'No resume is attached. If the profile has a portfolio or LinkedIn link, point to it; otherwise offer to send the resume.';

  let previous: EmailDraft | null = null;
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retry =
      previous === null
        ? ''
        : `\n\nYOUR PREVIOUS DRAFT WAS REJECTED\nSubject: ${previous.subject}\n${previous.body}\n\nFix every one of these and write it again:\n${problems.map((p) => `- ${p}`).join('\n')}`;
    const draft: EmailDraft = await claude.structured({
      tier: 'draft',
      system: DRAFT_SYSTEM,
      cachedContext: [profileText, sampleEmailsBlock(profile.sampleEmails)],
      user: `${posting}\n\nRESEARCH FACTS\n${facts}\n\nREADER: ${reader}\nRESUME: ${resume}${retry}`,
      schema: draftSchema,
    });
    previous = draft;

    problems = draftProblems(draft, profile.profile.fullName);
    if (problems.length > 0) continue;

    const check = await claude.structured({
      tier: 'fast',
      system: CHECK_SYSTEM,
      cachedContext: [profileText],
      user: `${posting}\n\nRESEARCH FACTS\n${facts}\n\nDRAFT\nSubject: ${draft.subject}\n${draft.body}`,
      schema: checkSchema,
    });
    // Pass or fail is decided here from the four answers, not by a verdict the model writes.
    const failed = [
      !check.claimsTraceable && 'A claim about the candidate is not in the profile.',
      !check.specificHook && 'There is no specific hook about this company.',
      !check.oneClearAsk && 'There is not exactly one clear ask.',
      !check.noFlatteryFiller && 'There is flattery or filler.',
    ].filter((reason): reason is string => typeof reason === 'string');
    if (failed.length === 0) return { ok: true, draft, problems: [] };
    problems = check.reasons.length > 0 ? check.reasons : failed;
  }
  return { ok: false, draft: previous, problems };
}

/** The text of the one follow-up, or null when two attempts both broke the content rules. */
export async function draftFollowup(
  claude: ClaudeClient,
  input: {
    profile: ProfileData;
    subject: string;
    firstEmail: string;
    jobTitle: string;
    companyName: string;
  },
): Promise<string | null> {
  const fullName = input.profile.profile.fullName;
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retry =
      problems.length === 0
        ? ''
        : `\n\nYour last attempt broke these rules:\n${problems.map((p) => `- ${p}`).join('\n')}`;
    const { body } = await claude.structured({
      tier: 'draft',
      system: FOLLOWUP_SYSTEM,
      cachedContext: [
        profileBlock(input.profile.profile),
        sampleEmailsBlock(input.profile.sampleEmails),
      ],
      user: `Company: ${input.companyName}\nRole: ${input.jobTitle}\n\nTHE FIRST EMAIL\nSubject: ${input.subject}\n${input.firstEmail}${retry}`,
      schema: followupSchema,
    });
    problems = draftProblems({ subject: input.subject, body }, fullName);
    if (problems.length === 0) return body.trim();
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The run.

export interface DraftingDeps {
  claude: ClaudeClient;
  pages: PageFetcher;
  /** When given, a Gmail draft is created for each finished email. */
  mail?: MailProvider;
  verifier?: EmailVerifier;
}

export interface DraftingOptions {
  limit?: number;
  env?: Env;
  log?: Log;
}

export interface DraftingSummary {
  considered: number;
  drafted: number;
  noContact: number;
  needsInput: number;
  autoApproved: number;
  /** Applications skipped because of an error; they stay queued for the next run. */
  failed: number;
}

export async function runDrafting(
  db: Db,
  deps: DraftingDeps,
  options: DraftingOptions = {},
): Promise<DraftingSummary> {
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const autoSend = autoSendMinScore(env);

  const stored = await loadProfile(db);
  if (!stored) throw new Error('No profile saved yet: fill in /profile before drafting emails.');
  // createDraftForApplication attaches the resume whenever the file exists.
  const resumeAttached = existsSync(stored.resumePath);

  // Queued and not drafted yet. A drafted application stays 'queued' until it is approved.
  const queued = await db
    .select({ application: applications, job: jobs, company: companies })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(companies, eq(companies.id, jobs.companyId))
    .where(and(eq(applications.status, 'queued'), isNull(applications.emailBody)))
    .orderBy(asc(applications.createdAt), asc(applications.id))
    .limit(options.limit ?? 1_000_000);

  const summary: DraftingSummary = {
    considered: queued.length,
    drafted: 0,
    noContact: 0,
    needsInput: 0,
    autoApproved: 0,
    failed: 0,
  };

  for (const { application, job, company } of queued) {
    try {
      // An application already marked "no contact" is not sent back through the company's
      // pages on every run: it only picks up a contact that has since been stored or pasted.
      const contact =
        application.needsInputQuestion === NO_CONTACT_QUESTION
          ? await findStoredContact(db, job)
          : await findContact(db, { pages: deps.pages, verifier: deps.verifier }, job);

      if (!contact || !contact.verified) {
        // Status stays 'queued' so the form flow can still pick the application up.
        await db
          .update(applications)
          .set({ needsInputQuestion: NO_CONTACT_QUESTION, updatedAt: new Date() })
          .where(eq(applications.id, application.id));
        summary.noContact += 1;
        continue;
      }
      await db
        .update(applications)
        .set({ contactId: contact.id, needsInputQuestion: null, updatedAt: new Date() })
        .where(eq(applications.id, application.id));

      const about = await aboutPageText(deps.pages, company);
      const research = await deps.claude.structured({
        tier: 'fast',
        system: RESEARCH_SYSTEM,
        user: `${postingBlock(job, company)}\n\nABOUT PAGE\n${about || '(not available)'}`,
        schema: researchSchema,
      });

      const outcome = await draftAndCheck(deps.claude, {
        job,
        company,
        contact,
        facts: research.facts.slice(0, 3),
        profile: stored.data,
        resumeAttached,
      });

      if (!outcome.ok || !outcome.draft) {
        await db
          .update(applications)
          .set({
            status: 'needs_input',
            needsInputQuestion: `The draft failed its check twice: ${outcome.problems.join(' ')}`,
            emailSubject: outcome.draft?.subject ?? null,
            emailBody: outcome.draft?.body ?? null,
            factsUsed: outcome.draft?.factsUsed ?? null,
            updatedAt: new Date(),
          })
          .where(eq(applications.id, application.id));
        summary.needsInput += 1;
        continue;
      }

      const approve = autoSend !== null && application.score >= autoSend;
      await db
        .update(applications)
        .set({
          emailSubject: outcome.draft.subject.trim(),
          emailBody: outcome.draft.body.trim(),
          factsUsed: outcome.draft.factsUsed,
          ...(approve ? { emailApproved: true, status: 'approved' as const } : {}),
          updatedAt: new Date(),
        })
        .where(eq(applications.id, application.id));
      summary.drafted += 1;
      if (approve) summary.autoApproved += 1;

      if (deps.mail) {
        try {
          await createDraftForApplication(db, deps.mail, application.id);
        } catch (error) {
          // The text is saved; `worker send` creates the Gmail draft when it is missing.
          log(
            `draft: application ${application.id}: Gmail draft not created: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch (error) {
      summary.failed += 1;
      log(
        `draft: application ${application.id} skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return summary;
}
