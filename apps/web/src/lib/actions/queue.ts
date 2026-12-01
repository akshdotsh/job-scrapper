'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { recordHumanAnswer } from '@branchroles/agent/apply';
import { getDb } from '@branchroles/db';
import { requireSession } from '../auth';
import {
  PIPELINE_MOVES,
  approveEmail,
  approveForm,
  getWaitingQuestion,
  moveApplication,
  saveDraft,
  setManualContact,
  skipApplication,
} from '../queries/queue';
import { getProfile } from '../queries/profile';

const idSchema = z.coerce.number().int().positive();

const draftSchema = z.object({
  id: idSchema,
  subject: z.string().trim().min(1, 'The subject is empty.').max(300),
  body: z.string().trim().min(1, 'The email body is empty.').max(20_000),
});

/** Back to the queue, scrolled to the application, with a short result message. */
function done(notice: string, id?: number): never {
  revalidatePath('/queue');
  revalidatePath('/pipeline');
  const anchor = id ? `#app-${id}` : '';
  redirect(`/queue?notice=${notice}${id ? `&app=${id}` : ''}${anchor}`);
}

function readDraft(formData: FormData) {
  return draftSchema.safeParse({
    id: formData.get('id'),
    subject: formData.get('subject'),
    body: formData.get('body'),
  });
}

export async function saveDraftAction(formData: FormData): Promise<void> {
  await requireSession();
  const draft = readDraft(formData);
  if (!draft.success) done('draft_invalid', idSchema.safeParse(formData.get('id')).data);
  const ok = await saveDraft(getDb(), draft.data.id, draft.data.subject, draft.data.body);
  done(ok ? 'draft_saved' : 'not_found', draft.data.id);
}

/**
 * Approves the email exactly as it is on screen: the text in the form is saved first, so what
 * you read is what gets sent.
 */
export async function approveEmailAction(formData: FormData): Promise<void> {
  await requireSession();
  const draft = readDraft(formData);
  if (!draft.success) done('draft_invalid', idSchema.safeParse(formData.get('id')).data);
  const db = getDb();
  await saveDraft(db, draft.data.id, draft.data.subject, draft.data.body);
  const ok = await approveEmail(db, draft.data.id);
  done(ok ? 'email_approved' : 'email_not_ready', draft.data.id);
}

export async function approveFormAction(formData: FormData): Promise<void> {
  await requireSession();
  const id = idSchema.safeParse(formData.get('id'));
  if (!id.success) done('not_found');
  const ok = await approveForm(getDb(), id.data);
  done(ok ? 'form_approved' : 'form_not_ready', id.data);
}

export async function skipAction(formData: FormData): Promise<void> {
  await requireSession();
  const id = idSchema.safeParse(formData.get('id'));
  if (!id.success) done('not_found');
  await skipApplication(getDb(), id.data);
  done('skipped');
}

const contactSchema = z.object({
  id: idSchema,
  name: z.string().trim().max(200),
  role: z.string().trim().max(200),
  email: z.email().max(320),
});

/** Step 5 of the contact ladder: a contact you found yourself. */
export async function setContactAction(formData: FormData): Promise<void> {
  await requireSession();
  const parsed = contactSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name') ?? '',
    role: formData.get('role') ?? '',
    email: String(formData.get('email') ?? '').trim(),
  });
  if (!parsed.success) done('contact_invalid', idSchema.safeParse(formData.get('id')).data);
  const result = await setManualContact(getDb(), parsed.data.id, {
    name: parsed.data.name || null,
    role: parsed.data.role || null,
    email: parsed.data.email,
  });
  const notice = { ok: 'contact_saved', not_found: 'not_found', suppressed: 'contact_suppressed' };
  done(notice[result], parsed.data.id);
}

const answerSchema = z.object({ id: idSchema, answer: z.string().trim().min(1).max(5000) });

/**
 * Saves the owner's answer to the question an application is waiting on. The saving itself is
 * the agent package's recordHumanAnswer(): the answer joins the profile's extraFacts, goes into
 * form_answers, the question is cleared and the application returns to the queue. The question
 * is read from the database and handed over exactly as stored.
 */
export async function answerAction(formData: FormData): Promise<void> {
  await requireSession();
  const parsed = answerSchema.safeParse({
    id: formData.get('id'),
    answer: formData.get('answer'),
  });
  if (!parsed.success) done('answer_invalid', idSchema.safeParse(formData.get('id')).data);
  const db = getDb();
  const waiting = await getWaitingQuestion(db, parsed.data.id);
  if (!waiting || waiting.status !== 'needs_input' || !waiting.question) {
    done('not_found', parsed.data.id);
  }
  // The answer is kept in the profile, so there has to be one.
  if (!(await getProfile(db))) done('answer_needs_profile', parsed.data.id);
  try {
    await recordHumanAnswer(db, parsed.data.id, waiting.question, parsed.data.answer);
  } catch {
    done('answer_failed', parsed.data.id);
  }
  revalidatePath('/profile');
  done('answer_saved', parsed.data.id);
}

const moveSchema = z.object({ id: idSchema, status: z.enum(PIPELINE_MOVES) });

export async function moveApplicationAction(formData: FormData): Promise<void> {
  await requireSession();
  const parsed = moveSchema.safeParse({
    id: formData.get('id'),
    status: formData.get('status'),
  });
  if (parsed.success) await moveApplication(getDb(), parsed.data.id, parsed.data.status);
  revalidatePath('/pipeline');
  revalidatePath('/queue');
}
