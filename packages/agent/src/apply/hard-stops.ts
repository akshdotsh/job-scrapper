// The three things the agent never handles itself: CAPTCHA, login walls and legal declarations.
// It only detects them and hands the page to the owner. Nothing here solves or bypasses anything.
import { isPrivacyAcknowledgement } from './fields';
import type { FormField, FormPage } from './types';

export type HardStopKind = 'captcha' | 'login_wall' | 'legal_declaration';

export interface HardStop {
  kind: HardStopKind;
  /** Shown to the owner as applications.needs_input_question. */
  message: string;
}

// Any CAPTCHA widget counts, including invisible ones: the rule is to stop, not to judge
// whether a challenge will actually be shown.
const CAPTCHA_SELECTOR = [
  'iframe[src*="recaptcha" i]',
  'iframe[src*="hcaptcha" i]',
  'iframe[src*="turnstile" i]',
  'iframe[src*="challenges.cloudflare.com" i]',
  'iframe[title*="captcha" i]',
  '.g-recaptcha',
  '.grecaptcha-badge',
  '.h-captcha',
  '.cf-turnstile',
  '[data-sitekey]',
  '[name="g-recaptcha-response"]',
  '[name="h-captcha-response"]',
  '[name="cf-turnstile-response"]',
  '[id*="captcha" i]',
  '[class*="captcha" i]',
].join(', ');
const CAPTCHA_TEXT =
  /verify (that )?you('re| are) (a )?human|i('m| am) not a robot|are you a robot|prove you('re| are) (a )?human|complete the captcha|security check to continue|protected by (re|h)captcha/i;

const LOGIN_TEXT =
  /(sign|log) ?in to (apply|continue|your account)|please (sign|log) ?in|(sign|log) ?in (is )?required|create an account to (apply|continue)|you must be (signed|logged) in/i;
const LOGIN_PATH =
  /^(login|log-in|log_in|signin|sign-in|sign_in|sso|saml2?|oauth2?|authorize|auth)$/i;
const LOGIN_HOST = /^(login|accounts?|auth|sso|id|signin)\./i;

// First-person assertions with legal weight. Safe to look for in the whole page text.
const LEGAL_ASSERTION =
  /under penalt(y|ies)|penalty of perjury|\bI\s+(hereby\s+)?(certify|declare|attest|affirm|swear)\b/i;
// Looked for in field labels only: a job description may mention a background check in passing.
const LEGAL_FIELD =
  /background (check|screening|investigation)|e-?signature|(electronic|digital) signature|\bsignature\b|sign (here|below)|type your (full |legal )?name (to|as) /i;

function isLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      LOGIN_HOST.test(parsed.hostname) ||
      parsed.pathname.split('/').some((segment) => LOGIN_PATH.test(segment))
    );
  } catch {
    return false;
  }
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 157)}...` : flat;
}

/** The legal declaration among the fields, if any. A plain privacy acknowledgement is not one. */
export function legalDeclarationField(fields: FormField[]): FormField | null {
  for (const field of fields) {
    const legal = LEGAL_ASSERTION.test(field.label) || LEGAL_FIELD.test(field.label);
    if (!legal) continue;
    // "I agree to the privacy policy" stays a privacy acknowledgement unless it also asserts
    // something under penalty or asks for a signature.
    if (isPrivacyAcknowledgement(field.label) && !LEGAL_ASSERTION.test(field.label)) continue;
    return field;
  }
  return null;
}

/**
 * Checks the page for a CAPTCHA, a login wall or a legal declaration.
 * Called before filling and again before submitting.
 */
export async function detectHardStop(
  page: FormPage,
  fields?: FormField[],
): Promise<HardStop | null> {
  const [url, text] = await Promise.all([page.url(), page.visibleText()]);

  if ((await page.count(CAPTCHA_SELECTOR)) > 0 || CAPTCHA_TEXT.test(text)) {
    return {
      kind: 'captcha',
      message: 'CAPTCHA on the application page: complete it and apply by hand',
    };
  }

  if (
    isLoginUrl(url) ||
    (await page.count('input[type="password"]')) > 0 ||
    LOGIN_TEXT.test(text)
  ) {
    return {
      kind: 'login_wall',
      message: 'Login required to apply: sign in and apply by hand',
    };
  }

  const legalField = legalDeclarationField(fields ?? (await page.listFields()));
  if (legalField) {
    return {
      kind: 'legal_declaration',
      message: `Legal declaration needs you: "${snippet(legalField.label)}"`,
    };
  }
  const assertion = LEGAL_ASSERTION.exec(text);
  if (assertion) {
    const around = text.slice(Math.max(0, assertion.index - 40), assertion.index + 120);
    return {
      kind: 'legal_declaration',
      message: `Legal declaration needs you: "${snippet(around)}"`,
    };
  }
  return null;
}
