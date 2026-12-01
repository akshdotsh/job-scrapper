// recordHumanAnswer and runApply (`pnpm worker apply`).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { applications, emailSends, jobs, profile } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  ApplicationNotFoundError,
  createFakeFormPage,
  createFakeOpener,
  prepareApplication,
  recordHumanAnswer,
  runApply,
  type ApplyDeps,
  type FakeFormPage,
} from '../../src/apply/index';
import { profileDataSchema } from '../../src/profile';
import {
  addApplication,
  BASE_PROFILE,
  CONFIRMATION_HTML,
  createScratch,
  fakeClaude,
  fakeDeps,
  fixture,
  getApplication,
  saveProfile,
  SNIPPETS,
  URLS,
  withExtra,
  type Scratch,
} from './helpers';

let t: TestDb;
let scratch: Scratch;

beforeAll(async () => {
  t = await createTestDb();
  scratch = createScratch();
});
afterAll(async () => {
  await t.destroy();
  scratch.cleanup();
});
beforeEach(async () => {
  // runApply works on every application in the database, so each test starts with none.
  await t.db.delete(emailSends);
  await t.db.delete(applications);
  await saveProfile(t.db, BASE_PROFILE, scratch.resumePath);
});

async function storedProfile() {
  const [row] = await t.db.select().from(profile).where(eq(profile.id, 1));
  return { raw: row?.data as Record<string, unknown>, data: profileDataSchema.parse(row?.data) };
}

const WHY_HTML = withExtra(
  fixture('greenhouse.html'),
  '<label for="why">Why do you want to work at Acme Payments?*</label><textarea id="why" name="why" required></textarea>' +
    '<label for="shift">Which shift do you prefer?*</label><select id="shift" name="shift" required><option value="">Select</option><option value="d">Day</option><option value="n">Night</option></select>',
);

describe('recordHumanAnswer', () => {
  it('saves the answer to the profile and the application, and requeues it', async () => {
    const { deps } = fakeDeps(fakeClaude(), scratch.dir, () => ({ html: WHY_HTML }));
    const id = await addApplication(t.db, URLS.greenhouse);
    await prepareApplication(t.db, deps, id);
    const waiting = await getApplication(t.db, id);
    expect(waiting.status).toBe('needs_input');
    expect(waiting.needsInputQuestion).toBe(
      'Why do you want to work at Acme Payments? (+1 more question waiting)',
    );

    // The dashboard may pass the stored text as is: the "(+1 more ...)" note is not the question.
    await recordHumanAnswer(
      t.db,
      id,
      waiting.needsInputQuestion ?? '',
      '  I use your ledger API every day.  ',
    );

    const row = await getApplication(t.db, id);
    expect(row.status).toBe('queued');
    expect(row.needsInputQuestion).toBeNull();
    expect(row.formAnswers).toMatchObject({
      'Why do you want to work at Acme Payments?': 'I use your ledger API every day.',
      'First Name': 'Asha',
    });
    const { data } = await storedProfile();
    expect(data.profile.extraFacts.at(-1)).toEqual({
      question: 'Why do you want to work at Acme Payments?',
      answer: 'I use your ledger API every day.',
    });
    expect(data.profile.extraFacts).toHaveLength(BASE_PROFILE.profile.extraFacts.length + 1);
  });

  it('is reused on the next run: one question at a time until the form can be filled', async () => {
    const claude = fakeClaude();
    const { deps, opener } = fakeDeps(claude, scratch.dir, () => ({ html: WHY_HTML }));
    const id = await addApplication(t.db, URLS.greenhouse);

    await prepareApplication(t.db, deps, id);
    await recordHumanAnswer(t.db, id, 'Why do you want to work at Acme Payments?', 'Ledgers.');

    await prepareApplication(t.db, deps, id);
    const second = await getApplication(t.db, id);
    expect(second.needsInputQuestion).toBe('Which shift do you prefer? [options: Day | Night]');
    await recordHumanAnswer(t.db, id, second.needsInputQuestion ?? '', 'day');

    const askedBefore = claude.requests.length;
    const outcome = await prepareApplication(t.db, deps, id);
    expect(outcome.result).toBe('prepared');
    const page = opener.sessions.at(-1)?.page;
    expect(page?.valuesOf('fill').why).toBe('Ledgers.');
    expect(page?.valuesOf('select').shift).toBe('Day');
    // The owner's answers are looked up, not sent back through the model.
    const lastRun = claude.requests.slice(askedBefore).map((request) => request.question);
    expect(lastRun).toContain('Which programming languages have you used in production?');
    expect(lastRun).not.toContain('Which shift do you prefer?');
    expect(lastRun).not.toContain('Why do you want to work at Acme Payments?');
    expect((await getApplication(t.db, id)).status).toBe('queued');
  });

  it('replaces an earlier answer to the same question and keeps the rest of the profile', async () => {
    await t.db
      .update(profile)
      .set({ data: { ...BASE_PROFILE, uiState: { tab: 'targets' } } })
      .where(eq(profile.id, 1));
    const id = await addApplication(t.db, URLS.lever, { status: 'needs_input' });

    await recordHumanAnswer(t.db, id, 'Current company', 'Newco');

    const { raw, data } = await storedProfile();
    expect(data.profile.extraFacts.filter((f) => /current company/i.test(f.question))).toEqual([
      { question: 'Current company', answer: 'Newco' },
    ]);
    expect(data.profile.fullName).toBe('Asha Verma');
    expect(data.sampleEmails).toEqual([]);
    expect(raw.uiState).toEqual({ tab: 'targets' });
  });

  it('does not pull a submitted application back into the queue', async () => {
    const id = await addApplication(t.db, URLS.lever, { status: 'form_submitted' });
    await recordHumanAnswer(t.db, id, 'Current company', 'Newco');
    expect((await getApplication(t.db, id)).status).toBe('form_submitted');
  });

  it('rejects an unknown application and an empty answer, changing nothing', async () => {
    await expect(recordHumanAnswer(t.db, 999_999, 'Q?', 'A')).rejects.toBeInstanceOf(
      ApplicationNotFoundError,
    );
    const id = await addApplication(t.db, URLS.lever, { status: 'needs_input' });
    await expect(recordHumanAnswer(t.db, id, 'Q?', '   ')).rejects.toThrow(/required/);
    const { data } = await storedProfile();
    expect(data.profile.extraFacts).toEqual(BASE_PROFILE.profile.extraFacts);
  });
});

describe('runApply', () => {
  const BROKEN = 'https://jobs.lever.co/acmepayments/broken-posting';

  /** Serves the right fixture per platform; the BROKEN posting fails to open. */
  function world(options: { confirm?: boolean; headful?: boolean } = {}) {
    const claude = fakeClaude();
    const opener = createFakeOpener(
      (url): FakeFormPage => {
        if (url.startsWith(BROKEN)) throw new Error('net::ERR_NAME_NOT_RESOLVED');
        const name = url.includes('greenhouse')
          ? 'greenhouse.html'
          : url.includes('lever')
            ? 'lever.html'
            : url.includes('ashby')
              ? 'ashby.html'
              : 'workable.html';
        const html = url.includes('needs-captcha')
          ? withExtra(fixture(name), SNIPPETS.recaptcha)
          : fixture(name);
        return createFakeFormPage({
          url,
          html,
          afterSubmit: options.confirm === false ? undefined : { html: CONFIRMATION_HTML },
        });
      },
      { headful: options.headful },
    );
    const deps: ApplyDeps = {
      claude,
      open: opener.open,
      dataDir: scratch.dir,
      confirmationTimeoutMs: 40,
      confirmationPollMs: 5,
      pauseMs: 0,
    };
    return { deps, opener, claude };
  }

  it('prepares queued and approved applications on supported platforms, and nothing else', async () => {
    const { deps, opener } = world();
    const greenhouse = await addApplication(t.db, URLS.greenhouse, { score: 95 });
    const workable = await addApplication(t.db, URLS.workable, { score: 90, status: 'approved' });
    const unsupported = await addApplication(t.db, URLS.unsupported, { score: 99 });
    const emailed = await addApplication(t.db, URLS.lever, { score: 99, status: 'emailed' });
    const waiting = await addApplication(t.db, URLS.ashby, { score: 99, status: 'needs_input' });
    const closed = await addApplication(t.db, URLS.ashby, { score: 99 });
    const closedRow = await getApplication(t.db, closed);
    await t.db.update(jobs).set({ closedAt: new Date() }).where(eq(jobs.id, closedRow.jobId));

    const result = await runApply(t.db, deps);

    expect(result).toMatchObject({ prepared: 2, submitted: 0, needsInput: 0, skipped: 1 });
    expect(result.failures).toEqual([]);
    expect(opener.opened).toEqual([URLS.greenhouse, `${URLS.workable}apply/`]);
    expect((await getApplication(t.db, greenhouse)).formScreenshotPath).not.toBeNull();
    expect((await getApplication(t.db, workable)).formScreenshotPath).not.toBeNull();
    // Unsupported in a batch run is left alone (the email route may still serve it).
    expect(await getApplication(t.db, unsupported)).toMatchObject({
      status: 'queued',
      formScreenshotPath: null,
    });
    for (const id of [emailed, waiting, closed]) {
      expect((await getApplication(t.db, id)).formScreenshotPath).toBeNull();
    }
    expect(opener.sessions.every((session) => !session.page.submitted)).toBe(true);
  });

  it('submits only what the owner approved, and does not prepare the same form twice', async () => {
    const { deps, opener } = world();
    const approvedId = await addApplication(t.db, URLS.lever);
    const unapprovedId = await addApplication(t.db, URLS.ashby);

    expect(await runApply(t.db, deps)).toMatchObject({ prepared: 2, submitted: 0 });
    await t.db
      .update(applications)
      .set({ formApproved: true })
      .where(eq(applications.id, approvedId));

    const second = await runApply(t.db, deps);
    expect(second).toMatchObject({ prepared: 0, submitted: 1, needsInput: 0, skipped: 0 });
    expect((await getApplication(t.db, approvedId)).status).toBe('form_submitted');
    expect(await getApplication(t.db, unapprovedId)).toMatchObject({
      status: 'queued',
      formApproved: false,
    });
    const submits = opener.sessions.filter((session) => session.page.submitted);
    expect(submits).toHaveLength(1);
    expect(submits[0]?.page.currentUrl).toContain('jobs.lever.co');

    // Nothing left to do: a third run opens no browser at all.
    const opens = opener.opened.length;
    expect(await runApply(t.db, deps)).toMatchObject({ prepared: 0, submitted: 0, skipped: 0 });
    expect(opener.opened).toHaveLength(opens);
  });

  it('never submits a second time after a submit without confirmation', async () => {
    const { deps, opener } = world({ confirm: false });
    const id = await addApplication(t.db, URLS.workable);
    await runApply(t.db, deps);
    await t.db.update(applications).set({ formApproved: true }).where(eq(applications.id, id));

    expect(await runApply(t.db, deps)).toMatchObject({ submitted: 0, needsInput: 1 });
    expect((await getApplication(t.db, id)).status).toBe('needs_input');

    // Even if the application is put back in the queue, the used-up approval does not carry over.
    await t.db.update(applications).set({ status: 'queued' }).where(eq(applications.id, id));
    await runApply(t.db, deps);
    await runApply(t.db, deps);
    expect(opener.sessions.filter((session) => session.page.submitted)).toHaveLength(1);
    expect((await getApplication(t.db, id)).status).not.toBe('form_submitted');
  });

  it('records a failing application and carries on with the rest', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps } = world();
    const broken = await addApplication(t.db, BROKEN, { score: 99 });
    const captcha = await addApplication(t.db, `${URLS.ashby}-needs-captcha`, { score: 98 });
    const fine = await addApplication(t.db, URLS.greenhouse, { score: 50 });

    const result = await runApply(t.db, deps);

    expect(result).toMatchObject({ prepared: 1, submitted: 0, needsInput: 1, skipped: 1 });
    expect(result.failures).toEqual([
      { applicationId: broken, error: 'net::ERR_NAME_NOT_RESOLVED' },
    ]);
    expect(error).toHaveBeenCalledOnce();
    // The failed one is untouched and will be tried again; the others were handled.
    expect(await getApplication(t.db, broken)).toMatchObject({
      status: 'queued',
      formScreenshotPath: null,
    });
    expect((await getApplication(t.db, captcha)).status).toBe('needs_input');
    expect((await getApplication(t.db, fine)).formScreenshotPath).not.toBeNull();
    error.mockRestore();
  });

  it('handles at most `limit` applications, best score first', async () => {
    const { deps, opener } = world();
    await addApplication(t.db, URLS.greenhouse, { score: 70 });
    await addApplication(t.db, URLS.lever, { score: 90 });
    await addApplication(t.db, URLS.workable, { score: 80 });

    expect(await runApply(t.db, deps, { limit: 2 })).toMatchObject({ prepared: 2 });
    expect(opener.opened).toEqual([`${URLS.lever}/apply`, `${URLS.workable}apply/`]);
  });

  it('opens one browser at a time and waits for the owner at a headful hard stop', async () => {
    const { deps, opener } = world({ headful: true });
    await addApplication(t.db, `${URLS.ashby}-needs-captcha`, { score: 99 });
    await addApplication(t.db, URLS.greenhouse, { score: 50 });

    let open = 0;
    let mostOpen = 0;
    const counting: ApplyDeps = {
      ...deps,
      open: async (url) => {
        const session = await opener.open(url);
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        const release = () => {
          open -= 1;
        };
        return {
          ...session,
          close: async () => {
            await session.close();
            release();
          },
          waitUntilClosed: async () => {
            await session.waitUntilClosed?.();
            release();
          },
        };
      },
    };

    const result = await runApply(t.db, counting);
    expect(result).toMatchObject({ needsInput: 1, prepared: 1 });
    expect(mostOpen).toBe(1);
    // The hard-stopped page was not closed by the agent: the owner closed it.
    expect(opener.sessions[0]?.closed).toBe(true);
    expect(opener.sessions).toHaveLength(2);
  });
});
