// The apply agent's approval queue and pipeline. Contact emails are private: these queries
// are the only place the site reads the contacts table, and only for /queue.
import { sql } from 'drizzle-orm';
import type { Db } from '@branchroles/db';
import { toDate } from './rows';

export const QUEUE_STATUSES = ['queued', 'needs_input', 'approved'] as const;

export interface QueueItem {
  id: number;
  status: string;
  score: number;
  scoreReasons: unknown;
  emailSubject: string | null;
  emailBody: string | null;
  emailApproved: boolean;
  formApproved: boolean;
  hasScreenshot: boolean;
  needsInputQuestion: string | null;
  createdAt: Date | null;
  job: {
    publicId: string;
    title: string;
    companyName: string;
    companySlug: string;
    locationText: string | null;
    remoteScope: string;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryCurrency: string | null;
    salaryPeriod: string | null;
    minYears: number | null;
    maxYears: number | null;
    techTags: string[];
    closedAt: Date | null;
    excerpt: string;
  };
  contact: {
    name: string | null;
    role: string | null;
    email: string;
    source: string;
    verified: boolean;
  } | null;
}

export async function getQueue(db: Db, limit = 50): Promise<QueueItem[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select a.id::int as "id", a.status as "status", a.score as "score",
      a.score_reasons as "scoreReasons", a.email_subject as "emailSubject",
      a.email_body as "emailBody", a.email_approved as "emailApproved",
      a.form_approved as "formApproved",
      (a.form_screenshot_path is not null and a.form_screenshot_path <> '') as "hasScreenshot",
      a.needs_input_question as "needsInputQuestion", a.created_at as "createdAt",
      j.public_id as "publicId", j.title as "title", c.name as "companyName",
      c.slug as "companySlug", j.location_text as "locationText",
      j.remote_scope as "remoteScope",
      j.salary_min::float8 as "salaryMin", j.salary_max::float8 as "salaryMax",
      j.salary_currency as "salaryCurrency", j.salary_period as "salaryPeriod",
      j.min_years as "minYears", j.max_years as "maxYears", j.tech_tags as "techTags",
      j.closed_at as "closedAt", left(j.description_text, 600) as "excerpt",
      ct.id::int as "contactId", ct.name as "contactName", ct.role as "contactRole",
      ct.email as "contactEmail", ct.source as "contactSource", ct.verified as "contactVerified"
    from applications a
    join jobs j on j.id = a.job_id
    join companies c on c.id = j.company_id
    left join contacts ct on ct.id = a.contact_id
    where a.status in ('queued', 'needs_input', 'approved')
    order by a.score desc, a.created_at, a.id
    limit ${limit}`);
  return rows.map((r) => ({
    id: r.id as number,
    status: r.status as string,
    score: r.score as number,
    scoreReasons: r.scoreReasons,
    emailSubject: (r.emailSubject as string | null) ?? null,
    emailBody: (r.emailBody as string | null) ?? null,
    emailApproved: r.emailApproved === true,
    formApproved: r.formApproved === true,
    hasScreenshot: r.hasScreenshot === true,
    needsInputQuestion: (r.needsInputQuestion as string | null) ?? null,
    createdAt: toDate(r.createdAt),
    job: {
      publicId: r.publicId as string,
      title: r.title as string,
      companyName: r.companyName as string,
      companySlug: r.companySlug as string,
      locationText: (r.locationText as string | null) ?? null,
      remoteScope: r.remoteScope as string,
      salaryMin: (r.salaryMin as number | null) ?? null,
      salaryMax: (r.salaryMax as number | null) ?? null,
      salaryCurrency: (r.salaryCurrency as string | null) ?? null,
      salaryPeriod: (r.salaryPeriod as string | null) ?? null,
      minYears: (r.minYears as number | null) ?? null,
      maxYears: (r.maxYears as number | null) ?? null,
      techTags: (r.techTags as string[] | null) ?? [],
      closedAt: toDate(r.closedAt),
      excerpt: (r.excerpt as string | null) ?? '',
    },
    contact: r.contactId
      ? {
          name: (r.contactName as string | null) ?? null,
          role: (r.contactRole as string | null) ?? null,
          email: r.contactEmail as string,
          source: r.contactSource as string,
          verified: r.contactVerified === true,
        }
      : null,
  }));
}

/** The reasons the scoring call gave, whatever shape it stored them in. */
export function scoreReasonLines(value: unknown): { reasons: string[]; missing: string[] } {
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  if (Array.isArray(value)) return { reasons: strings(value), missing: [] };
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return {
      reasons: strings(o.reasons),
      missing: strings(o.missing ?? o.missingRequirements ?? o.missing_requirements),
    };
  }
  if (typeof value === 'string' && value.trim()) return { reasons: [value], missing: [] };
  return { reasons: [], missing: [] };
}

export async function getScreenshotPath(db: Db, applicationId: number): Promise<string | null> {
  const rows = await db.execute<{ path: string | null }>(
    sql`select form_screenshot_path as "path" from applications where id = ${applicationId}`,
  );
  return rows[0]?.path ?? null;
}

// --- writes ---------------------------------------------------------------------------------

/** Saves an edited draft. An edited draft is no longer the one that was approved. */
export async function saveDraft(
  db: Db,
  id: number,
  subject: string,
  body: string,
): Promise<boolean> {
  const rows = await db.execute(sql`
    update applications
    set email_subject = ${subject}, email_body = ${body}, email_approved = false,
      status = case when status = 'approved' then 'queued' else status end,
      updated_at = now()
    where id = ${id} and status in ('queued', 'needs_input', 'approved')
    returning id`);
  return rows.length > 0;
}

/** Approves the email. Refused in SQL unless there is a draft and a contact to send it to. */
export async function approveEmail(db: Db, id: number): Promise<boolean> {
  const rows = await db.execute(sql`
    update applications
    set email_approved = true, status = 'approved', updated_at = now()
    where id = ${id} and status in ('queued', 'approved')
      and contact_id is not null
      and coalesce(btrim(email_subject), '') <> ''
      and coalesce(btrim(email_body), '') <> ''
    returning id`);
  return rows.length > 0;
}

/** Approves submitting the filled form. Only when there is a screenshot to have looked at. */
export async function approveForm(db: Db, id: number): Promise<boolean> {
  const rows = await db.execute(sql`
    update applications
    set form_approved = true, updated_at = now()
    where id = ${id} and status in ('queued', 'approved')
      and coalesce(form_screenshot_path, '') <> ''
    returning id`);
  return rows.length > 0;
}

export async function skipApplication(db: Db, id: number): Promise<boolean> {
  const rows = await db.execute(sql`
    update applications
    set status = 'skipped', email_approved = false, form_approved = false, updated_at = now()
    where id = ${id} and status in ('queued', 'needs_input', 'approved')
    returning id`);
  return rows.length > 0;
}

export type SetContactResult = 'ok' | 'not_found' | 'suppressed';

/** A contact pasted by hand (step 5 of the ladder): stored as manual and verified. */
export async function setManualContact(
  db: Db,
  id: number,
  contact: { name: string | null; role: string | null; email: string },
): Promise<SetContactResult> {
  const email = contact.email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    const apps = await tx.execute<{ companyId: number }>(sql`
      select j.company_id::int as "companyId"
      from applications a join jobs j on j.id = a.job_id
      where a.id = ${id} for update of a`);
    const app = apps[0];
    if (!app) return 'not_found';
    const blocked = await tx.execute(
      sql`select 1 from suppression where lower(email) = ${email} limit 1`,
    );
    if (blocked.length > 0) return 'suppressed';
    const saved = await tx.execute<{ id: number }>(sql`
      insert into contacts (company_id, name, role, email, source, verified)
      values (${app.companyId}, ${contact.name}, ${contact.role}, ${email}, 'manual', true)
      on conflict (company_id, email) do update
        set name = coalesce(excluded.name, contacts.name),
            role = coalesce(excluded.role, contacts.role),
            source = 'manual', verified = true
      returning id::int as "id"`);
    const contactId = saved[0]?.id;
    if (!contactId) return 'not_found';
    // A new recipient has not been approved yet.
    await tx.execute(sql`
      update applications
      set contact_id = ${contactId}, email_approved = false,
        status = case when status = 'approved' then 'queued' else status end,
        updated_at = now()
      where id = ${id}`);
    return 'ok';
  });
}

/** form_answers has no fixed shape yet: keep whatever is there and add the new answer. */
export function addFormAnswer(existing: unknown, question: string, answer: string): unknown {
  if (Array.isArray(existing)) return [...existing, { question, answer }];
  if (existing && typeof existing === 'object') {
    return { ...(existing as Record<string, unknown>), [question]: answer };
  }
  return [{ question, answer }];
}

export type AnswerResult = 'ok' | 'not_found' | 'ok_no_profile';

/**
 * Answers the question an application is waiting on: the answer joins the profile's extra
 * facts (so the agent can reuse it), goes into form_answers, and the application is queued again.
 */
export async function answerQuestion(db: Db, id: number, answer: string): Promise<AnswerResult> {
  return db.transaction(async (tx) => {
    const apps = await tx.execute<{ question: string | null; formAnswers: unknown }>(sql`
      select needs_input_question as "question", form_answers as "formAnswers"
      from applications where id = ${id} and status = 'needs_input' for update`);
    const app = apps[0];
    if (!app) return 'not_found';
    const question = app.question?.trim() || 'Question from the application form';
    const formAnswers = addFormAnswer(app.formAnswers, question, answer);
    await tx.execute(sql`
      update applications
      set form_answers = ${JSON.stringify(formAnswers)}::jsonb,
        needs_input_question = null, status = 'queued', updated_at = now()
      where id = ${id}`);
    const fact = JSON.stringify([{ question, answer }]);
    const updated = await tx.execute(sql`
      update profile
      set data = jsonb_set(
            case when jsonb_typeof(data -> 'profile') = 'object' then data
                 else jsonb_set(data, '{profile}', '{}'::jsonb) end,
            '{profile,extraFacts}',
            coalesce(
              case when jsonb_typeof(data -> 'profile' -> 'extraFacts') = 'array'
                   then data -> 'profile' -> 'extraFacts' end,
              '[]'::jsonb) || ${fact}::jsonb),
        updated_at = now()
      where id = 1
      returning id`);
    return updated.length > 0 ? 'ok' : 'ok_no_profile';
  });
}

// --- pipeline -------------------------------------------------------------------------------

export interface PipelineRow {
  id: number;
  status: string;
  score: number;
  sentAt: Date | null;
  repliedAt: Date | null;
  createdAt: Date | null;
  publicId: string;
  title: string;
  companyName: string;
  companySlug: string;
}

export async function getStatusCounts(db: Db): Promise<Record<string, number>> {
  const rows = await db.execute<{ status: string; n: number }>(
    sql`select status as "status", count(*)::int as "n" from applications group by status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export async function getPipeline(db: Db, limit = 200): Promise<PipelineRow[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select a.id::int as "id", a.status as "status", a.score as "score",
      a.sent_at as "sentAt", a.replied_at as "repliedAt", a.created_at as "createdAt",
      j.public_id as "publicId", j.title as "title",
      c.name as "companyName", c.slug as "companySlug"
    from applications a
    join jobs j on j.id = a.job_id
    join companies c on c.id = j.company_id
    order by coalesce(a.replied_at, a.sent_at, a.created_at) desc, a.id desc
    limit ${limit}`);
  return rows.map((r) => ({
    id: r.id as number,
    status: r.status as string,
    score: r.score as number,
    sentAt: toDate(r.sentAt),
    repliedAt: toDate(r.repliedAt),
    createdAt: toDate(r.createdAt),
    publicId: r.publicId as string,
    title: r.title as string,
    companyName: r.companyName as string,
    companySlug: r.companySlug as string,
  }));
}

export interface WeekRate extends Record<string, unknown> {
  /** ISO week, e.g. 2026-W48. */
  week: string;
  emailed: number;
  replied: number;
}

/** Emails sent per ISO week and how many of those got a reply. Newest week first. */
export async function getWeeklyReplyRate(db: Db, weeks = 12): Promise<WeekRate[]> {
  const rows = await db.execute<WeekRate>(sql`
    select to_char(date_trunc('week', sent_at at time zone 'UTC'), 'IYYY-"W"IW') as "week",
      count(*)::int as "emailed",
      count(replied_at)::int as "replied"
    from applications
    where sent_at is not null
    group by 1
    order by 1 desc
    limit ${weeks}`);
  return [...rows];
}

export interface SuppressionCounts {
  total: number;
  bounces: number;
}

export async function getSuppressionCounts(db: Db): Promise<SuppressionCounts> {
  const rows = await db.execute<{ total: number; bounces: number }>(sql`
    select count(*)::int as "total",
      (count(*) filter (where reason ilike '%bounce%'))::int as "bounces"
    from suppression`);
  return { total: rows[0]?.total ?? 0, bounces: rows[0]?.bounces ?? 0 };
}

export const PIPELINE_MOVES = ['interview', 'rejected'] as const;

export async function moveApplication(
  db: Db,
  id: number,
  status: (typeof PIPELINE_MOVES)[number],
): Promise<boolean> {
  const rows = await db.execute(sql`
    update applications set status = ${status}, updated_at = now()
    where id = ${id}
    returning id`);
  return rows.length > 0;
}
