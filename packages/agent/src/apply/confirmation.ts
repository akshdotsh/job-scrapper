// Tells a real "application received" page from everything else. form_submitted is only ever
// set on the strength of this check.
import type { FormPage } from './types';

const CONFIRMATION_TEXT =
  /application (has been |was |is )?(successfully )?(submitted|received|sent)|thank(s| you) for (applying|your application|submitting)|we('ve| have) received your application|successfully (applied|submitted)|your application is on its way/i;
const CONFIRMATION_PATH =
  /^(confirmation|confirmed|thanks|thank-you|thank_you|thankyou|success|submitted|application-submitted)$/i;

export interface PageSnapshot {
  url: string;
  text: string;
}

export async function snapshot(page: FormPage): Promise<PageSnapshot> {
  return { url: await page.url(), text: await page.visibleText() };
}

function confirmationUrl(url: string): boolean {
  try {
    return new URL(url).pathname.split('/').some((segment) => CONFIRMATION_PATH.test(segment));
  } catch {
    return false;
  }
}

/** True when `now` shows a confirmation that was not already there in `before` (pre-submit). */
export function isConfirmation(now: PageSnapshot, before: PageSnapshot): boolean {
  if (now.url !== before.url && confirmationUrl(now.url)) return true;
  return CONFIRMATION_TEXT.test(now.text) && !CONFIRMATION_TEXT.test(before.text);
}

/** Polls the page after the submit click until a confirmation shows or the timeout passes. */
export async function waitForConfirmation(
  page: FormPage,
  before: PageSnapshot,
  timeoutMs: number,
  pollMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await page.wait(Math.max(1, Math.min(pollMs, deadline - Date.now())));
    try {
      if (isConfirmation(await snapshot(page), before)) return true;
    } catch {
      // The page is mid-navigation: read it again on the next round.
    }
    if (Date.now() >= deadline) return false;
  }
}
