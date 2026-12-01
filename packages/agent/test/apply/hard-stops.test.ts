// Detection of the three hard stops on fake pages. What the filler does about them is covered
// in prepare.test.ts and submit.test.ts.
import { describe, expect, it } from 'vitest';
import { createFakeFormPage, detectHardStop } from '../../src/apply/index';
import { fixture, SNIPPETS, URLS, withExtra } from './helpers';

const FIXTURES = ['greenhouse.html', 'lever.html', 'ashby.html', 'workable.html'];

function pageWith(extra: string, base = 'greenhouse.html', url: string = URLS.greenhouse) {
  return createFakeFormPage({ url, html: withExtra(fixture(base), extra) });
}

describe('detectHardStop', () => {
  it.each(FIXTURES)('finds nothing on the plain %s fixture', async (name) => {
    const page = createFakeFormPage({ url: URLS.greenhouse, html: fixture(name) });
    expect(await detectHardStop(page)).toBeNull();
  });

  it.each([
    ['a reCAPTCHA widget', SNIPPETS.recaptcha],
    ['an invisible hCaptcha element', SNIPPETS.hcaptcha],
    ['a Turnstile iframe', SNIPPETS.turnstile],
    ['"verify you are human" text', SNIPPETS.humanText],
    [
      'a reCAPTCHA response field',
      '<textarea name="g-recaptcha-response" style="display:none"></textarea>',
    ],
  ])('stops on %s', async (_what, snippet) => {
    const stop = await detectHardStop(pageWith(snippet));
    expect(stop?.kind).toBe('captcha');
    expect(stop?.message).toMatch(/CAPTCHA/);
  });

  it.each([
    ['a password field', SNIPPETS.password],
    ['"sign in to apply" text', SNIPPETS.signInText],
  ])('stops on %s', async (_what, snippet) => {
    const stop = await detectHardStop(pageWith(snippet));
    expect(stop?.kind).toBe('login_wall');
    expect(stop?.message).toMatch(/Login required/);
  });

  it.each([
    'https://jobs.lever.co/login?redirect=%2Facme%2F1%2Fapply',
    'https://accounts.google.com/o/oauth2/auth?client_id=x',
    'https://acme.okta.com/app/sso/saml',
    'https://apply.workable.com/signin',
  ])('stops on a redirect to %s', async (url) => {
    const page = createFakeFormPage({ url, html: '<body><h1>Welcome back</h1></body>' });
    expect((await detectHardStop(page))?.kind).toBe('login_wall');
  });

  it.each([
    ['a required "I certify" checkbox', SNIPPETS.certifyCheckbox],
    ['"under penalty of perjury" text', SNIPPETS.penaltyText],
    ['background-check consent', SNIPPETS.backgroundCheck],
    ['an e-signature field', SNIPPETS.signature],
  ])('stops on %s', async (_what, snippet) => {
    const stop = await detectHardStop(pageWith(snippet));
    expect(stop?.kind).toBe('legal_declaration');
    expect(stop?.message).toMatch(/^Legal declaration needs you: "/);
  });

  it('does not treat a plain privacy-policy acknowledgement as a legal declaration', async () => {
    expect(await detectHardStop(pageWith(SNIPPETS.privacy))).toBeNull();
  });

  it('does not treat EEO "decline to answer" options as a legal declaration', async () => {
    // The Greenhouse and Lever fixtures carry EEO sections; the plain-fixture test covers them.
    const page = pageWith(
      '<label for="race">Race</label><select id="race" name="race"><option value="">Select</option><option value="x">I decline to answer</option></select>',
    );
    expect(await detectHardStop(page)).toBeNull();
  });

  it('does not stop because the job description mentions a background check', async () => {
    const html = fixture('greenhouse.html');
    expect(html).toMatch(/background check/);
    expect(await detectHardStop(createFakeFormPage({ url: URLS.greenhouse, html }))).toBeNull();
  });

  it('still stops when a privacy acknowledgement also asserts something under penalty', async () => {
    const stop = await detectHardStop(
      pageWith(
        '<label><input type="checkbox" name="x" required /> I agree to the Privacy Policy and I certify under penalty of law that my answers are true.</label>',
      ),
    );
    expect(stop?.kind).toBe('legal_declaration');
  });
});
