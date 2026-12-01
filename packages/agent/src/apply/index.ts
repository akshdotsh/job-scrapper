// `pnpm worker apply`: fill the job's own application form from the profile, save a screenshot
// for review, and submit only after the owner approved it. The safety rules live in this code,
// not in a prompt: hard stops, truthful answers by lookup, approval before submit, and
// form_submitted only after a confirmation was seen.
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Db } from '@branchroles/db';
import {
  bareQuestion,
  decideField,
  formatPendingQuestions,
  setField,
  type AnswerContext,
  type PendingQuestion,
} from './answers';
import { snapshot, waitForConfirmation } from './confirmation';
import { detectHardStop } from './hard-stops';
import { applicationFormUrl, detectPlatform } from './platform';
import { profileForModel } from './questions';
import {
  appendExtraFact,
  listPrepareCandidates,
  listSubmitCandidates,
  loadApplication,
  loadProfile,
  readFormAnswers,
  SUBMITTABLE,
  updateApplication,
} from './store';
import {
  NotApprovedError,
  NotPreparedError,
  NotSubmittableError,
  type ApplyDeps,
  type ApplyOutcome,
  type FormField,
  type FormPage,
  type FormSession,
  type NeedsInputReason,
} from './types';

export * from './types';
export { applicationFormUrl, detectPlatform } from './platform';
export { detectHardStop, type HardStop, type HardStopKind } from './hard-stops';
export { extractFields, findSubmitSelector } from './dom';
export { createPlaywrightFormPage, openApplicationPage } from './playwright';
export { formAnswerSchema, FORM_ANSWER_SYSTEM, type FormAnswer } from './questions';
export { bareQuestion, formatPendingQuestions } from './answers';
export {
  createFakeFormPage,
  createFakeOpener,
  createFakeSession,
  FakeFormPage,
  type FakeCall,
  type FakePageOptions,
  type FakeSession,
} from './testing';

export const UNSUPPORTED_MESSAGE = 'Unsupported application form: apply by hand';
export const NO_CONFIRMATION_MESSAGE = 'Submitted but no confirmation page was seen: check by hand';

// Filling a field can reveal follow-up fields; re-read the form a few times, not forever.
const MAX_PASSES = 4;
const NEVER_PREPARED = ['form_submitted', 'skipped', 'rejected'];

function dataDir(deps: ApplyDeps): string {
  return (deps.dataDir ?? process.env.DATA_DIR ?? './data').replace(/[\\/]+$/, '');
}

/** Where the review screenshot of an application is saved. */
export function screenshotPathFor(dir: string, applicationId: number): string {
  return `${dir}/screenshots/application-${applicationId}.png`;
}

/** The form_answers key of every field: its label, made unique with the field name if needed. */
function keyFields(fields: FormField[]): Array<{ key: string; field: FormField }> {
  const base = (field: FormField) => field.label || field.name || field.selector;
  const counts = new Map<string, number>();
  for (const field of fields) counts.set(base(field), (counts.get(base(field)) ?? 0) + 1);
  return fields.map((field) => ({
    key:
      (counts.get(base(field)) ?? 0) > 1
        ? `${base(field)} (${field.name || field.selector})`
        : base(field),
    field,
  }));
}

async function needsInput(
  db: Db,
  applicationId: number,
  reason: NeedsInputReason,
  question: string,
  extra: { pageLeftOpen?: boolean; values?: Parameters<typeof updateApplication>[2] } = {},
): Promise<ApplyOutcome> {
  await updateApplication(db, applicationId, {
    ...extra.values,
    status: 'needs_input',
    needsInputQuestion: question,
  });
  return {
    applicationId,
    result: 'needs_input',
    reason,
    question,
    pageLeftOpen: extra.pageLeftOpen ?? false,
  };
}

/**
 * Steps 1 to 5 for one application: open the form, stop on a hard stop, fill it from the
 * profile, save the review screenshot and the answers. Never submits.
 */
export async function prepareApplication(
  db: Db,
  deps: ApplyDeps,
  applicationId: number,
): Promise<ApplyOutcome> {
  const { application, job, company } = await loadApplication(db, applicationId);
  if (NEVER_PREPARED.includes(application.status)) {
    return { applicationId, result: 'skipped', reason: `status is ${application.status}` };
  }
  const platform = detectPlatform(job.applyUrl);
  const formUrl = applicationFormUrl(job.applyUrl);
  if (!platform || !formUrl) {
    return needsInput(db, applicationId, 'unsupported', UNSUPPORTED_MESSAGE);
  }
  const { data, resumePath } = await loadProfile(db);
  if (!resumePath || !existsSync(resumePath)) {
    return needsInput(
      db,
      applicationId,
      'missing_resume',
      `Resume file not found at "${resumePath}": upload it on the profile page`,
    );
  }

  const context: AnswerContext = {
    claude: deps.claude,
    platform,
    profile: data.profile,
    resumePath,
    profileJson: profileForModel(data.profile),
    jobTitle: job.title,
    company,
  };

  const session = await deps.open(formUrl);
  let leaveOpen = false;
  try {
    const { page } = session;
    let fields = await page.listFields();
    const stop = await detectHardStop(page, fields);
    if (stop) {
      leaveOpen = session.headful;
      return await needsInput(db, applicationId, stop.kind, stop.message, {
        pageLeftOpen: leaveOpen,
      });
    }
    if (fields.length === 0) {
      return await needsInput(
        db,
        applicationId,
        'no_form',
        'No application form found on the page: apply by hand',
      );
    }

    const answers: Record<string, string> = {};
    const pending: PendingQuestion[] = [];
    const seen = new Set<string>();
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const fresh = keyFields(fields).filter(({ field }) => !seen.has(field.selector));
      if (fresh.length === 0) break;
      const decided: Array<{ field: FormField; value: string }> = [];
      for (const { key, field } of fresh) {
        seen.add(field.selector);
        const decision = await decideField(context, field);
        if (decision.action === 'ask') pending.push(decision.pending);
        if (decision.action === 'set') {
          answers[key] = decision.value;
          decided.push({ field, value: decision.value });
        }
      }
      // Nothing is typed into a form that cannot be completed without the owner.
      if (pending.length > 0) break;
      for (const { field, value } of decided) await setField(page, field, value);
      fields = await page.listFields();
    }

    if (pending.length > 0) {
      return await needsInput(db, applicationId, 'question', formatPendingQuestions(pending), {
        values: { formAnswers: answers },
      });
    }

    const stopAfterFill = await detectHardStop(page);
    if (stopAfterFill) {
      leaveOpen = session.headful;
      return await needsInput(db, applicationId, stopAfterFill.kind, stopAfterFill.message, {
        pageLeftOpen: leaveOpen,
      });
    }

    const screenshotPath = screenshotPathFor(dataDir(deps), applicationId);
    await mkdir(dirname(screenshotPath), { recursive: true });
    await page.screenshot(screenshotPath);
    await updateApplication(db, applicationId, {
      formAnswers: answers,
      formScreenshotPath: screenshotPath,
      // A new screenshot always needs a new approval.
      formApproved: false,
      needsInputQuestion: null,
      ...(application.status === 'needs_input' ? { status: 'queued' as const } : {}),
    });
    return { applicationId, result: 'prepared', screenshotPath, answers };
  } finally {
    if (!leaveOpen) await session.close();
  }
}

/** Re-fills the form from the answers the owner reviewed. Resolves the problem, if any. */
async function refill(page: FormPage, saved: Record<string, string>): Promise<string | null> {
  const applied = new Set<string>();
  const seen = new Set<string>();
  let fields = await page.listFields();
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const fresh = keyFields(fields).filter(({ field }) => !seen.has(field.selector));
    if (fresh.length === 0) break;
    for (const { key, field } of fresh) {
      seen.add(field.selector);
      const value = saved[key];
      if (value === undefined) {
        if (field.required) return `"${key}" is required but was not on the reviewed form`;
        continue;
      }
      if (field.options.length > 0 && !field.options.some((option) => option.label === value)) {
        return `"${key}" no longer offers "${value}"`;
      }
      await setField(page, field, value);
      applied.add(key);
    }
    fields = await page.listFields();
  }
  const missing = Object.keys(saved).find((key) => !applied.has(key));
  return missing === undefined ? null : `"${missing}" is no longer on the form`;
}

/**
 * Step 6 for one application: re-open, re-fill from the saved answers, re-check the hard
 * stops, click submit, and mark form_submitted only when a confirmation is seen.
 * Throws NotApprovedError unless applications.form_approved is true.
 */
export async function submitApplication(
  db: Db,
  deps: ApplyDeps,
  applicationId: number,
): Promise<ApplyOutcome> {
  const { application, job } = await loadApplication(db, applicationId);
  if (!application.formApproved) throw new NotApprovedError(applicationId);
  if (!SUBMITTABLE.includes(application.status)) {
    throw new NotSubmittableError(applicationId, application.status);
  }
  const saved = readFormAnswers(application.formAnswers);
  if (!application.formScreenshotPath || Object.keys(saved).length === 0) {
    throw new NotPreparedError(applicationId);
  }
  const formUrl = applicationFormUrl(job.applyUrl);
  if (!formUrl) return needsInput(db, applicationId, 'unsupported', UNSUPPORTED_MESSAGE);

  const session = await deps.open(formUrl);
  let leaveOpen = false;
  try {
    const { page } = session;
    const stop = await detectHardStop(page);
    if (stop) {
      leaveOpen = session.headful;
      return await needsInput(db, applicationId, stop.kind, stop.message, {
        pageLeftOpen: leaveOpen,
      });
    }

    const problem = await refill(page, saved);
    // A hard stop that shows up during the re-fill outranks "the form changed".
    const stopBeforeSubmit = await detectHardStop(page);
    if (stopBeforeSubmit) {
      leaveOpen = session.headful;
      return await needsInput(db, applicationId, stopBeforeSubmit.kind, stopBeforeSubmit.message, {
        pageLeftOpen: leaveOpen,
      });
    }
    if (problem) {
      // What the owner approved is not what would be sent: it has to be prepared and reviewed again.
      return await needsInput(
        db,
        applicationId,
        'form_changed',
        `The form changed since it was reviewed (${problem}): review it again`,
        { values: { formApproved: false, formScreenshotPath: null } },
      );
    }

    const before = await snapshot(page);
    if (!(await page.clickSubmit())) {
      leaveOpen = session.headful;
      return await needsInput(
        db,
        applicationId,
        'no_submit_button',
        'Could not find the submit button: apply by hand',
        { pageLeftOpen: leaveOpen },
      );
    }

    // From here on the application may have been sent. Whatever happens next, it is never
    // submitted a second time without the owner: on any doubt the approval is withdrawn.
    let confirmed = false;
    try {
      confirmed = await waitForConfirmation(
        page,
        before,
        deps.confirmationTimeoutMs ?? 30_000,
        deps.confirmationPollMs ?? 1_000,
      );
    } catch {
      confirmed = false;
    }
    if (!confirmed) {
      leaveOpen = session.headful;
      return await needsInput(db, applicationId, 'no_confirmation', NO_CONFIRMATION_MESSAGE, {
        pageLeftOpen: leaveOpen,
        values: { formApproved: false },
      });
    }
    await updateApplication(db, applicationId, {
      status: 'form_submitted',
      needsInputQuestion: null,
    });
    return { applicationId, result: 'submitted' };
  } finally {
    if (!leaveOpen) await session.close();
  }
}

export interface ApplyRunResult {
  prepared: number;
  submitted: number;
  needsInput: number;
  /** Unsupported platforms plus applications that failed with an error. */
  skipped: number;
  /** The applications that threw, with the error. They are retried on the next run. */
  failures: Array<{ applicationId: number; error: string }>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One run of `pnpm worker apply`: submits approved forms, then prepares forms for queued or
 * approved applications on a supported platform. One application at a time, one browser at
 * a time. An application that throws is recorded and skipped; the run goes on.
 */
export async function runApply(
  db: Db,
  deps: ApplyDeps,
  options: { limit?: number } = {},
): Promise<ApplyRunResult> {
  const result: ApplyRunResult = {
    prepared: 0,
    submitted: 0,
    needsInput: 0,
    skipped: 0,
    failures: [],
  };
  const limit = options.limit ?? 10;
  const pauseMs = deps.pauseMs ?? 4_000;

  const sessions: FormSession[] = [];
  const tracked: ApplyDeps = {
    ...deps,
    open: async (url) => {
      const session = await deps.open(url);
      sessions.push(session);
      return session;
    },
  };

  const work: Array<{ id: number; step: 'submit' | 'prepare' }> = [];
  for (const id of await listSubmitCandidates(db)) work.push({ id, step: 'submit' });
  for (const candidate of await listPrepareCandidates(db)) {
    if (detectPlatform(candidate.applyUrl)) work.push({ id: candidate.id, step: 'prepare' });
    else result.skipped += 1;
  }

  let done = 0;
  for (const { id, step } of work) {
    if (done >= limit) break;
    if (done > 0 && pauseMs > 0) await sleep(pauseMs);
    done += 1;
    try {
      const outcome =
        step === 'submit'
          ? await submitApplication(db, tracked, id)
          : await prepareApplication(db, tracked, id);
      if (outcome.result === 'prepared') result.prepared += 1;
      else if (outcome.result === 'submitted') result.submitted += 1;
      else if (outcome.result === 'needs_input') result.needsInput += 1;
      else result.skipped += 1;
      // Headful hard stop: the owner has the window. Wait for them before the next browser.
      if (outcome.result === 'needs_input' && outcome.pageLeftOpen) {
        await sessions.at(-1)?.waitUntilClosed?.();
      }
    } catch (error) {
      // First line only: a Playwright error goes on to log the values it was typing.
      const [message = ''] = (error instanceof Error ? error.message : String(error)).split('\n');
      result.skipped += 1;
      result.failures.push({ applicationId: id, error: message });
      console.error(`apply: application ${id} failed during ${step}: ${message}`);
    }
  }
  return result;
}

/**
 * Saves an answer the owner typed for a question the agent could not answer: into the
 * profile's extraFacts (reused next time) and into the application's form_answers. Clears the
 * question and puts the application back in the queue.
 */
export async function recordHumanAnswer(
  db: Db,
  applicationId: number,
  question: string,
  answer: string,
): Promise<void> {
  const bare = bareQuestion(question);
  const text = answer.trim();
  if (!bare || !text) throw new Error('A question and an answer are both required.');
  await db.transaction(async (tx) => {
    const { application } = await loadApplication(tx, applicationId);
    await appendExtraFact(tx, bare, text);
    await updateApplication(tx, applicationId, {
      formAnswers: { ...readFormAnswers(application.formAnswers), [bare]: text },
      needsInputQuestion: null,
      // Only an application that was waiting goes back to the queue: a submitted one stays put.
      ...(application.status === 'needs_input' ? { status: 'queued' as const } : {}),
    });
  });
}
