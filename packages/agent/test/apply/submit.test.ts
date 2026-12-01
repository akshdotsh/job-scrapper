// submitApplication: only after approval, from the saved answers, with the hard stops checked
// again, and form_submitted only when a confirmation is actually seen.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { eq } from 'drizzle-orm';
import { applications } from '@branchroles/db';
import {
  NO_CONFIRMATION_MESSAGE,
  NotApprovedError,
  NotPreparedError,
  NotSubmittableError,
  prepareApplication,
  submitApplication,
  type FakePageOptions,
} from '../../src/apply/index';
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
  await saveProfile(t.db, BASE_PROFILE, scratch.resumePath);
});

type Platform = 'greenhouse' | 'lever' | 'ashby' | 'workable';

/** A model that must not be reached: submitting re-fills from the saved answers. */
const forbiddenClaude = () =>
  fakeClaude(() => {
    throw new Error('the model must not be asked again at submit time');
  });

/** An application whose form was prepared from the fixture and then approved by the owner. */
async function approved(platform: Platform): Promise<number> {
  const { deps } = fakeDeps(fakeClaude(), scratch.dir, () => ({
    html: fixture(`${platform}.html`),
  }));
  const id = await addApplication(t.db, URLS[platform]);
  const outcome = await prepareApplication(t.db, deps, id);
  expect(outcome.result).toBe('prepared');
  await t.db.update(applications).set({ formApproved: true }).where(eq(applications.id, id));
  return id;
}

async function submit(
  id: number,
  page: Omit<FakePageOptions, 'url'>,
  options: { headful?: boolean } = {},
) {
  const claude = forbiddenClaude();
  const { deps, opener } = fakeDeps(claude, scratch.dir, () => page, options);
  const outcome = await submitApplication(t.db, deps, id);
  const session = opener.sessions[0];
  return {
    outcome,
    claude,
    opener,
    session,
    page: session?.page,
    row: await getApplication(t.db, id),
  };
}

describe('approval gate', () => {
  it('refuses to submit a form the owner has not approved', async () => {
    const { deps, opener } = fakeDeps(fakeClaude(), scratch.dir, () => ({
      html: fixture('lever.html'),
      afterSubmit: { html: CONFIRMATION_HTML },
    }));
    const id = await addApplication(t.db, URLS.lever);
    await prepareApplication(t.db, deps, id);
    const opensBefore = opener.opened.length;

    await expect(submitApplication(t.db, deps, id)).rejects.toBeInstanceOf(NotApprovedError);
    expect(opener.opened).toHaveLength(opensBefore);
    expect(opener.sessions.every((session) => !session.page.submitted)).toBe(true);
    expect((await getApplication(t.db, id)).status).toBe('queued');
  });

  it('refuses an approved application that has no reviewed form', async () => {
    const { deps, opener } = fakeDeps(fakeClaude(), scratch.dir, () => ({
      html: fixture('lever.html'),
    }));
    const id = await addApplication(t.db, URLS.lever, { formApproved: true });
    await expect(submitApplication(t.db, deps, id)).rejects.toBeInstanceOf(NotPreparedError);
    expect(opener.opened).toEqual([]);
  });

  it.each(['form_submitted', 'needs_input', 'skipped'] as const)(
    'refuses an application whose status is %s',
    async (status) => {
      const id = await approved('lever');
      await t.db.update(applications).set({ status }).where(eq(applications.id, id));
      const { deps, opener } = fakeDeps(fakeClaude(), scratch.dir, () => ({
        html: fixture('lever.html'),
        afterSubmit: { html: CONFIRMATION_HTML },
      }));
      await expect(submitApplication(t.db, deps, id)).rejects.toBeInstanceOf(NotSubmittableError);
      expect(opener.opened).toEqual([]);
    },
  );
});

describe('submitting an approved form', () => {
  it.each(['greenhouse', 'lever', 'ashby', 'workable'] as const)(
    're-fills the %s form from the saved answers and marks it submitted on confirmation',
    async (platform) => {
      const id = await approved(platform);
      const saved = (await getApplication(t.db, id)).formAnswers as Record<string, string>;

      const { outcome, page, row, claude, session } = await submit(id, {
        html: fixture(`${platform}.html`),
        afterSubmit: { html: CONFIRMATION_HTML },
      });

      expect(outcome).toEqual({ applicationId: id, result: 'submitted' });
      expect(row).toMatchObject({ status: 'form_submitted', needsInputQuestion: null });
      expect(claude.requests).toEqual([]);
      // Every saved answer was put back into the form, and submit was clicked once, last.
      const typed = [
        ...Object.values(page?.valuesOf('fill') ?? {}),
        ...Object.values(page?.valuesOf('select') ?? {}),
        ...Object.values(page?.valuesOf('upload') ?? {}),
      ];
      const ticked = page?.calls.filter((call) => call.op === 'check').length ?? 0;
      expect(typed.length + ticked).toBe(Object.keys(saved).length);
      expect(typed).toEqual(
        expect.arrayContaining(Object.values(saved).filter((value) => value !== 'Checked')),
      );
      expect(Object.values(page?.valuesOf('upload') ?? {})).toEqual([scratch.resumePath]);
      expect(page?.calls.filter((call) => call.op === 'submit')).toHaveLength(1);
      expect(page?.calls.at(-1)).toEqual({ op: 'submit' });
      expect(session?.closed).toBe(true);
    },
  );

  it('accepts a confirmation URL as proof', async () => {
    const id = await approved('lever');
    const { outcome, row } = await submit(id, {
      html: fixture('lever.html'),
      afterSubmit: {
        url: `${URLS.lever}/thanks`,
        html: '<body><h1>Acme Payments</h1><p>We will be in touch.</p></body>',
      },
    });
    expect(outcome.result).toBe('submitted');
    expect(row.status).toBe('form_submitted');
  });

  it('never marks it submitted when no confirmation appears', async () => {
    const id = await approved('greenhouse');
    const { outcome, page, row } = await submit(id, { html: fixture('greenhouse.html') });

    expect(page?.submitted).toBe(true);
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'no_confirmation' });
    expect(row.status).toBe('needs_input');
    expect(row.needsInputQuestion).toBe(NO_CONFIRMATION_MESSAGE);
    expect(NO_CONFIRMATION_MESSAGE).toBe(
      'Submitted but no confirmation page was seen: check by hand',
    );
    // The approval is used up: it can never be sent a second time without the owner.
    expect(row.formApproved).toBe(false);
  });

  it('does not take an error page for a confirmation', async () => {
    const id = await approved('workable');
    const { row } = await submit(id, {
      html: fixture('workable.html'),
      afterSubmit: { html: '<body><h1>Something went wrong</h1><p>Please try again.</p></body>' },
    });
    expect(row.status).toBe('needs_input');
    expect(row.status).not.toBe('form_submitted');
  });
});

describe('hard stops at submit time', () => {
  it.each([
    ['captcha', SNIPPETS.recaptcha, /^CAPTCHA on the application page/],
    ['login_wall', SNIPPETS.signInText, /^Login required to apply/],
    ['legal_declaration', SNIPPETS.penaltyText, /^Legal declaration needs you/],
  ])(
    '%s on the re-opened page: nothing is filled or submitted',
    async (reason, snippet, message) => {
      const id = await approved('greenhouse');
      const { outcome, page, row, session } = await submit(id, {
        html: withExtra(fixture('greenhouse.html'), snippet),
        afterSubmit: { html: CONFIRMATION_HTML },
      });
      expect(outcome).toMatchObject({ result: 'needs_input', reason, pageLeftOpen: false });
      expect(page?.calls).toEqual([]);
      expect(row.status).toBe('needs_input');
      expect(row.needsInputQuestion).toMatch(message);
      expect(session?.closed).toBe(true);
    },
  );

  it.each([
    ['captcha', SNIPPETS.turnstile],
    ['login_wall', SNIPPETS.password],
    ['legal_declaration', SNIPPETS.backgroundCheck],
  ])('%s appearing after the re-fill: submit is not clicked', async (reason, snippet) => {
    const id = await approved('lever');
    const base = fixture('lever.html');
    const { outcome, page, row } = await submit(id, {
      html: base,
      afterSubmit: { html: CONFIRMATION_HTML },
      onCall: (call, fake) => {
        if (call.op === 'upload') fake.load(withExtra(base, snippet));
      },
    });
    expect(outcome).toMatchObject({ result: 'needs_input', reason });
    expect(page?.submitted).toBe(false);
    expect(row.status).toBe('needs_input');
  });

  it('leaves the page open for the owner when the browser is headful', async () => {
    const id = await approved('ashby');
    const { outcome, session, page } = await submit(
      id,
      { html: withExtra(fixture('ashby.html'), SNIPPETS.recaptcha) },
      { headful: true },
    );
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'captcha', pageLeftOpen: true });
    expect(session?.closed).toBe(false);
    expect(page?.submitted).toBe(false);
  });
});

describe('a form that is not what the owner reviewed', () => {
  it('does not submit when a new required question has appeared', async () => {
    const id = await approved('workable');
    const { outcome, page, row } = await submit(id, {
      html: withExtra(
        fixture('workable.html'),
        '<label for="new">Why this role?*</label><textarea id="new" name="new" required></textarea>',
      ),
      afterSubmit: { html: CONFIRMATION_HTML },
    });
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'form_changed' });
    expect(page?.submitted).toBe(false);
    expect(row).toMatchObject({
      status: 'needs_input',
      formApproved: false,
      formScreenshotPath: null,
    });
    expect(row.needsInputQuestion).toMatch(/form changed since it was reviewed/);
  });

  it('does not submit when a reviewed answer can no longer be entered', async () => {
    const id = await approved('workable');
    const { outcome, page } = await submit(id, {
      html: fixture('workable.html').replace('6-9 years', '6-10 years'),
      afterSubmit: { html: CONFIRMATION_HTML },
    });
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'form_changed' });
    expect(page?.submitted).toBe(false);
  });

  it('hands over when there is no submit button', async () => {
    const id = await approved('workable');
    const { outcome, row } = await submit(id, {
      html: fixture('workable.html').replace(
        '<button type="submit" data-ui="apply-button">Submit application</button>',
        '',
      ),
    });
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'no_submit_button' });
    expect(row.status).toBe('needs_input');
  });
});
