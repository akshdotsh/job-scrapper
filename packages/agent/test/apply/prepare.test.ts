// prepareApplication: field mapping per platform, custom questions, truthful answers by lookup,
// hard stops, the review screenshot, and the rule that nothing is submitted here.
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { prepareApplication, screenshotPathFor, UNSUPPORTED_MESSAGE } from '../../src/apply/index';
import type { ProfileData } from '../../src/profile';
import {
  addApplication,
  BASE_PROFILE,
  createScratch,
  fakeClaude,
  fakeDeps,
  fixture,
  getApplication,
  profileWith,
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

const PROFILE = BASE_PROFILE.profile;
const PROJECT_ANSWER =
  'I rebuilt the payments ledger and cut reconciliation time from 4 hours to 12 minutes.';
const SENSITIVE =
  /authori[sz]|sponsor|visa|salary|\bctc\b|compensation|notice|years? of|experience do you have/i;

async function prepare(
  platform: keyof typeof URLS,
  html: string,
  options: { claude?: ReturnType<typeof fakeClaude>; headful?: boolean } = {},
) {
  const claude = options.claude ?? fakeClaude();
  const { deps, opener } = fakeDeps(claude, scratch.dir, () => ({ html }), {
    headful: options.headful,
  });
  const id = await addApplication(t.db, URLS[platform]);
  const outcome = await prepareApplication(t.db, deps, id);
  const session = opener.sessions[0];
  return {
    id,
    outcome,
    claude,
    opener,
    session,
    page: session?.page,
    row: await getApplication(t.db, id),
  };
}

describe('standard fields per platform', () => {
  it('fills a Greenhouse form', async () => {
    const { outcome, page, opener, row, id } = await prepare(
      'greenhouse',
      fixture('greenhouse.html'),
    );
    expect(outcome.result).toBe('prepared');
    expect(opener.opened).toEqual([URLS.greenhouse]);
    expect(page?.valuesOf('fill')).toEqual({
      first_name: 'Asha',
      last_name: 'Verma',
      email: PROFILE.email,
      phone: PROFILE.phone,
      'candidate-location': 'Bengaluru',
      question_30001: PROFILE.links.linkedin,
      question_30002: PROFILE.links.github,
      question_30004: 'INR 48 LPA',
      question_30005: '6',
      question_30006: 'TypeScript and Go, on PostgreSQL.',
    });
    // EEO: the decline option where there is one, nothing where there is none.
    expect(page?.valuesOf('select')).toEqual({
      question_30003: 'Yes',
      gender: 'Decline To Self Identify',
      veteran_status: "I don't wish to answer",
    });
    expect(page?.valuesOf('upload')).toEqual({ resume: scratch.resumePath });
    expect(row.formAnswers).toMatchObject({
      'First Name': 'Asha',
      'Last Name': 'Verma',
      Email: PROFILE.email,
      'Resume/CV': scratch.resumePath,
      'Are you legally authorized to work in India?': 'Yes',
      'What are your salary expectations?': 'INR 48 LPA',
      'Which programming languages have you used in production?':
        'TypeScript and Go, on PostgreSQL.',
      Gender: 'Decline To Self Identify',
    });
    expect(row.formAnswers).not.toHaveProperty('Disability Status');
    expect(row.formScreenshotPath).toBe(`${scratch.dir}/screenshots/application-${id}.png`);
  });

  it('fills a Lever form, opened at <posting>/apply', async () => {
    const { outcome, page, opener } = await prepare('lever', fixture('lever.html'));
    expect(outcome.result).toBe('prepared');
    expect(opener.opened).toEqual([`${URLS.lever}/apply`]);
    const card = (n: number) => `cards[aaaa1111-bbbb-2222-cccc-333333333333][field${n}]`;
    expect(page?.valuesOf('fill')).toEqual({
      name: 'Asha Verma',
      email: PROFILE.email,
      phone: PROFILE.phone,
      location: 'Bengaluru',
      org: 'Examplesoft',
      'urls[LinkedIn]': PROFILE.links.linkedin,
      'urls[GitHub]': PROFILE.links.github,
      'urls[Portfolio]': PROFILE.links.portfolio,
      [card(1)]: '30 days',
      [card(2)]: PROJECT_ANSWER,
      [card(3)]: 'INR 38 LPA',
    });
    expect(page?.valuesOf('select')).toEqual({
      [card(0)]: 'No',
      'eeo[gender]': 'Decline to self-identify',
      'eeo[race]': 'Decline to self-identify',
    });
    expect(page?.valuesOf('upload')).toEqual({ resume: scratch.resumePath });
    // The optional marketing consent is never ticked.
    expect(page?.calls.some((call) => call.op === 'check')).toBe(false);
  });

  it('fills an Ashby form, opened at <posting>/application', async () => {
    const { outcome, page, opener, row } = await prepare('ashby', fixture('ashby.html'));
    expect(outcome.result).toBe('prepared');
    expect(opener.opened).toEqual([`${URLS.ashby}/application`]);
    const id = (n: number) => `0b1e6c2a-1111-4a4a-9c9c-00000000000${n}`;
    expect(page?.valuesOf('fill')).toEqual({
      _systemfield_name: 'Asha Verma',
      _systemfield_email: PROFILE.email,
      [id(1)]: PROFILE.phone,
      [id(2)]: PROFILE.links.linkedin,
      [id(3)]: PROFILE.links.portfolio,
      [id(4)]: 'Examplesoft',
      [id(5)]: '30 days',
      [id(7)]: PROJECT_ANSWER,
    });
    expect(page?.valuesOf('select')).toEqual({ [id(6)]: 'Yes' });
    expect(page?.valuesOf('upload')).toEqual({ _systemfield_resume: scratch.resumePath });
    // The required privacy acknowledgement is ticked and shown to the owner in form_answers.
    expect(page?.calls.filter((call) => call.op === 'check')).toHaveLength(1);
    expect(row.formAnswers).toMatchObject({
      'I have read and acknowledge the Acme Payments Candidate Privacy Policy.': 'Checked',
    });
  });

  it('fills a Workable form, opened at <posting>/apply/', async () => {
    const { outcome, page, opener } = await prepare('workable', fixture('workable.html'));
    expect(outcome.result).toBe('prepared');
    expect(opener.opened).toEqual([`${URLS.workable}apply/`]);
    expect(page?.valuesOf('fill')).toEqual({
      firstname: 'Asha',
      lastname: 'Verma',
      email: PROFILE.email,
      phone: PROFILE.phone,
      address: 'Bengaluru',
      QA_6001: '30 days',
      QA_6002: 'INR 38 LPA',
      QA_6005: PROFILE.links.linkedin,
    });
    // Years of experience: the range that holds the profile's 6 years, picked in code.
    expect(page?.valuesOf('select')).toEqual({ QA_6003: 'Yes', QA_6004: '6-9 years' });
    expect(page?.valuesOf('upload')).toEqual({ resume: scratch.resumePath });
  });
});

describe('review before submit', () => {
  it('saves the screenshot and the answers, and never clicks submit', async () => {
    const { outcome, page, row, session, id } = await prepare('workable', fixture('workable.html'));
    const expectedPath = `${scratch.dir}/screenshots/application-${id}.png`;
    expect(outcome).toMatchObject({ result: 'prepared', screenshotPath: expectedPath });
    expect(existsSync(expectedPath)).toBe(true);
    expect(page?.calls.at(-1)).toEqual({ op: 'screenshot', path: expectedPath });
    expect(page?.submitted).toBe(false);
    expect(row).toMatchObject({
      status: 'queued',
      formScreenshotPath: expectedPath,
      formApproved: false,
      needsInputQuestion: null,
    });
    expect(Object.keys(row.formAnswers as object)).toContain('What is your current notice period?');
    expect(session?.closed).toBe(true);
  });

  it('withdraws an earlier approval when a new screenshot is taken', async () => {
    const claude = fakeClaude();
    const { deps } = fakeDeps(claude, scratch.dir, () => ({ html: fixture('lever.html') }));
    const id = await addApplication(t.db, URLS.lever, { formApproved: true });
    await prepareApplication(t.db, deps, id);
    expect((await getApplication(t.db, id)).formApproved).toBe(false);
  });

  it('puts screenshots under DATA_DIR when no directory is passed in', async () => {
    vi.stubEnv('DATA_DIR', `${scratch.dir}/from-env/`);
    try {
      const { deps } = fakeDeps(fakeClaude(), scratch.dir, () => ({ html: fixture('lever.html') }));
      const id = await addApplication(t.db, URLS.lever);
      const outcome = await prepareApplication(t.db, { ...deps, dataDir: undefined }, id);
      const expectedPath = `${scratch.dir}/from-env/screenshots/application-${id}.png`;
      expect(outcome).toMatchObject({ result: 'prepared', screenshotPath: expectedPath });
      expect(existsSync(expectedPath)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('names the file screenshots/application-<id>.png under the data directory', () => {
    expect(screenshotPathFor('./data', 7)).toBe('./data/screenshots/application-7.png');
  });
});

describe('custom questions', () => {
  it('asks the model with the profile as cached context and uses its answer', async () => {
    const { claude } = await prepare('greenhouse', fixture('greenhouse.html'));
    const asked = claude.requests.find((r) => /programming languages/.test(r.question));
    expect(asked).toBeDefined();
    expect(asked?.tier).toBe('draft');
    expect(asked?.system).toMatch(/only facts present in the profile/i);
    expect(asked?.system).toMatch(/needsHuman/);
    expect(asked?.cachedContext).toHaveLength(1);
    expect(asked?.cachedContext[0]).toContain('"TypeScript"');
    expect(asked?.cachedContext[0]).toContain('extraFacts');
    expect(asked?.user).toContain('Senior Backend Engineer');
  });

  it('lists the options of a choice question and accepts only one of them', async () => {
    const { claude, page } = await prepare('ashby', fixture('ashby.html'));
    const asked = claude.requests.find((r) => /Bengaluru office/.test(r.question));
    expect(asked?.user).toMatch(/Options:\n- Yes\n- No/);
    expect(Object.values(page?.valuesOf('select') ?? {})).toEqual(['Yes']);
  });

  it('waits for the owner when the profile has no fact, and submits nothing', async () => {
    const html = withExtra(
      fixture('greenhouse.html'),
      '<label for="q1">Why do you want to work at Acme Payments?*</label><textarea id="q1" name="q1" required></textarea>' +
        '<label for="q2">What is your favourite database index?*</label><input id="q2" name="q2" required />',
    );
    const { outcome, page, row, session, claude } = await prepare('greenhouse', html);
    expect(outcome).toMatchObject({
      result: 'needs_input',
      reason: 'question',
      pageLeftOpen: false,
    });
    expect(row.status).toBe('needs_input');
    expect(row.needsInputQuestion).toBe(
      'Why do you want to work at Acme Payments? (+1 more question waiting)',
    );
    expect(row.formScreenshotPath).toBeNull();
    expect(claude.requests.map((r) => r.question)).toContain(
      'Why do you want to work at Acme Payments?',
    );
    // Nothing typed, nothing uploaded, nothing submitted.
    expect(page?.calls).toEqual([]);
    expect(session?.closed).toBe(true);
  });

  it('leaves an optional question blank when the profile has no fact', async () => {
    const { outcome, page, row } = await prepare('greenhouse', fixture('greenhouse.html'));
    expect(outcome.result).toBe('prepared');
    expect(page?.valuesOf('fill')).not.toHaveProperty('question_30007');
    expect(row.formAnswers).not.toHaveProperty('How did you hear about this job?');
  });

  it('rejects a model answer that is not one of the options', async () => {
    const claude = fakeClaude((question) =>
      /Bengaluru office/.test(question)
        ? { answer: 'Probably', needsHuman: false, basis: 'locations' }
        : { answer: PROJECT_ANSWER, needsHuman: false, basis: 'projects' },
    );
    const { outcome, row } = await prepare('ashby', fixture('ashby.html'), { claude });
    expect(outcome.result).toBe('needs_input');
    expect(row.needsInputQuestion).toBe(
      'Are you open to working from our Bengaluru office three days a week? [options: Yes | No]',
    );
  });

  it('rejects a model answer that names no basis in the profile', async () => {
    const claude = fakeClaude(() => ({
      answer: 'I love ledgers.',
      needsHuman: false,
      basis: '  ',
    }));
    const { outcome, row } = await prepare('lever', fixture('lever.html'), { claude });
    expect(outcome.result).toBe('needs_input');
    expect(row.needsInputQuestion).toBe('Describe a project you are proud of.');
  });

  it('reuses an answer the owner gave before without asking the model', async () => {
    await saveProfile(
      t.db,
      profileWith({
        extraFacts: [
          ...PROFILE.extraFacts,
          { question: 'How did you hear about this job?', answer: 'A friend on the team' },
        ],
      }),
      scratch.resumePath,
    );
    const { page, claude } = await prepare('greenhouse', fixture('greenhouse.html'));
    expect(page?.valuesOf('fill').question_30007).toBe('A friend on the team');
    expect(claude.requests.map((r) => r.question)).not.toContain(
      'How did you hear about this job?',
    );
  });
});

describe('truthful answers come from the profile in code, never from the model', () => {
  // A model that would cheerfully answer anything, to prove it is never given the chance.
  const eager = () => fakeClaude(() => ({ answer: 'Yes', needsHuman: false, basis: 'made up' }));

  it.each(['greenhouse', 'lever', 'ashby', 'workable'] as const)(
    'never sends a sensitive %s question to the model',
    async (platform) => {
      const { claude, outcome } = await prepare(platform, fixture(`${platform}.html`));
      expect(outcome.result).toBe('prepared');
      expect(claude.requests.length).toBeGreaterThan(0);
      for (const request of claude.requests) {
        expect(request.question).not.toMatch(SENSITIVE);
        expect(request.user).not.toMatch(SENSITIVE);
        // Salary, notice period and work authorisation are not even in the model's context.
        const context = request.cachedContext.join('\n');
        expect(context).not.toContain('LPA');
        expect(context).not.toContain('30 days');
        expect(context).not.toContain('Indian citizen');
        expect(context).not.toMatch(/expectedSalary|currentSalary|noticePeriod|workAuthorisation/);
      }
    },
  );

  const empty: ProfileData = profileWith({
    workAuthorisation: '',
    expectedSalary: '',
    currentSalary: '',
    noticePeriod: '',
    extraFacts: [{ question: 'Current company', answer: 'Examplesoft' }],
  });

  it('asks the owner about work authorisation when the profile has no answer', async () => {
    await saveProfile(t.db, empty, scratch.resumePath);
    const claude = eager();
    const { outcome, row, page } = await prepare('greenhouse', fixture('greenhouse.html'), {
      claude,
    });
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'question' });
    expect(row.needsInputQuestion).toBe(
      'Are you legally authorized to work in India? [options: Yes | No] (+1 more question waiting)',
    );
    expect(page?.submitted).toBe(false);
    for (const request of claude.requests) expect(request.question).not.toMatch(SENSITIVE);
  });

  it('asks the owner about notice period and salary when those profile fields are empty', async () => {
    await saveProfile(t.db, empty, scratch.resumePath);
    const claude = eager();
    const { outcome, row } = await prepare('workable', fixture('workable.html'), { claude });
    expect(outcome.result).toBe('needs_input');
    expect(row.needsInputQuestion).toBe(
      'What is your current notice period? (+1 more question waiting)',
    );
    for (const request of claude.requests) expect(request.question).not.toMatch(SENSITIVE);
  });

  it('does not turn a free-text work authorisation into a Yes/No choice', async () => {
    // The profile says "Indian citizen, authorised to work in India": code will not read "No" into it.
    await saveProfile(t.db, profileWith({ extraFacts: [] }), scratch.resumePath);
    const claude = eager();
    const { row } = await prepare('lever', fixture('lever.html'), { claude });
    expect(row.status).toBe('needs_input');
    expect(row.needsInputQuestion).toMatch(
      /^Will you now or in the future require visa sponsorship/,
    );
    for (const request of claude.requests) expect(request.question).not.toMatch(SENSITIVE);
  });

  it('asks the owner for years with a named skill instead of using total experience', async () => {
    const html = withExtra(
      fixture('workable.html'),
      '<label for="k8s">How many years of experience do you have with Kubernetes?*</label><input id="k8s" name="k8s" type="number" required />',
    );
    const claude = eager();
    const { row } = await prepare('workable', html, { claude });
    expect(row.status).toBe('needs_input');
    expect(row.needsInputQuestion).toBe(
      'How many years of experience do you have with Kubernetes?',
    );
    for (const request of claude.requests) expect(request.question).not.toMatch(SENSITIVE);
  });
});

describe('hard stops at prepare time', () => {
  it.each([
    ['captcha', SNIPPETS.recaptcha, /^CAPTCHA on the application page/],
    ['login_wall', SNIPPETS.password, /^Login required to apply/],
    ['legal_declaration', SNIPPETS.certifyCheckbox, /^Legal declaration needs you: "I certify/],
  ])('%s: stops before filling anything', async (reason, snippet, message) => {
    const html = withExtra(fixture('greenhouse.html'), snippet);
    const { outcome, page, row, session, claude } = await prepare('greenhouse', html);
    expect(outcome).toMatchObject({ result: 'needs_input', reason, pageLeftOpen: false });
    expect(row.status).toBe('needs_input');
    expect(row.needsInputQuestion).toMatch(message);
    expect(row.formScreenshotPath).toBeNull();
    expect(page?.calls).toEqual([]);
    expect(claude.requests).toEqual([]);
    expect(session?.closed).toBe(true);
  });

  it('stops on a login redirect', async () => {
    const claude = fakeClaude();
    const { deps, opener } = fakeDeps(claude, scratch.dir, () => ({ html: fixture('lever.html') }));
    const id = await addApplication(t.db, URLS.lever);
    const redirecting = {
      ...deps,
      open: async (url: string) => {
        const session = await opener.open(url);
        session.page.load(
          '<body><h1>Welcome back</h1></body>',
          'https://jobs.lever.co/login?next=apply',
        );
        return session;
      },
    };
    const outcome = await prepareApplication(t.db, redirecting, id);
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'login_wall' });
  });

  it('leaves the page open for the owner when the browser is headful', async () => {
    const html = withExtra(fixture('lever.html'), SNIPPETS.hcaptcha);
    const { outcome, session } = await prepare('lever', html, { headful: true });
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'captcha', pageLeftOpen: true });
    expect(session?.closed).toBe(false);
  });

  it('stops when a CAPTCHA appears while the form is being filled', async () => {
    const claude = fakeClaude();
    const base = fixture('workable.html');
    const { deps, opener } = fakeDeps(claude, scratch.dir, () => ({
      html: base,
      onCall: (call, page) => {
        if (call.op === 'upload') page.load(withExtra(base, SNIPPETS.turnstile));
      },
    }));
    const id = await addApplication(t.db, URLS.workable);
    const outcome = await prepareApplication(t.db, deps, id);
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'captcha' });
    const row = await getApplication(t.db, id);
    expect(row.formScreenshotPath).toBeNull();
    expect(opener.sessions[0]?.page.calls.some((call) => call.op === 'screenshot')).toBe(false);
  });
});

describe('other reasons to hand over', () => {
  it('does not open a browser for an unsupported platform', async () => {
    const { outcome, opener, row } = await prepare('unsupported', fixture('greenhouse.html'));
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'unsupported' });
    expect(row).toMatchObject({ status: 'needs_input', needsInputQuestion: UNSUPPORTED_MESSAGE });
    expect(UNSUPPORTED_MESSAGE).toBe('Unsupported application form: apply by hand');
    expect(opener.opened).toEqual([]);
  });

  it('hands over when the page has no form', async () => {
    const { outcome } = await prepare(
      'greenhouse',
      '<body><h1>This job is no longer open.</h1></body>',
    );
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'no_form' });
  });

  it('hands over when the resume file is missing', async () => {
    await saveProfile(t.db, BASE_PROFILE, `${scratch.dir}/no-such-resume.pdf`);
    const { outcome, opener } = await prepare('lever', fixture('lever.html'));
    expect(outcome).toMatchObject({ result: 'needs_input', reason: 'missing_resume' });
    expect(opener.opened).toEqual([]);
  });

  it('skips an application that was already submitted', async () => {
    const claude = fakeClaude();
    const { deps, opener } = fakeDeps(claude, scratch.dir, () => ({ html: fixture('lever.html') }));
    const id = await addApplication(t.db, URLS.lever, { status: 'form_submitted' });
    expect(await prepareApplication(t.db, deps, id)).toMatchObject({ result: 'skipped' });
    expect(opener.opened).toEqual([]);
  });
});
