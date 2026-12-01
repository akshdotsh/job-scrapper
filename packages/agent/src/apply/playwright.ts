// The real FormPage: a thin layer over a Playwright page. Reading the form is done by dom.ts on
// page.content(), so the only logic here is "do this to that selector".
// No stealth, no CAPTCHA solving, no login automation: hard stops are handled by stopping.
import type { Page } from 'playwright';
import { extractFields, findSubmitSelector } from './dom';
import type { FormField, FormPage, FormSession } from './types';

const ALWAYS_LISTED = new Set(['file', 'radio', 'checkbox', 'checkbox-group']);
const APPLY_LINK = /^apply( now| for this (job|role|position))?$/i;

export function createPlaywrightFormPage(page: Page): FormPage {
  const control = (selector: string) => page.locator(selector).first();

  return {
    url: async () => page.url(),

    async listFields() {
      const listed: FormField[] = [];
      for (const field of extractFields(await page.content())) {
        // Upload inputs and styled radios/checkboxes are usually hidden behind other elements.
        const keep =
          ALWAYS_LISTED.has(field.type) ||
          (await control(field.selector)
            .isVisible()
            .catch(() => false));
        if (keep) listed.push(field);
      }
      return listed;
    },

    async fill(field, value) {
      await control(field.selector).fill(value);
      if (field.type === 'combobox') {
        // Best effort: pick the suggestion that matches what was typed, if a list opens.
        await page
          .getByRole('option', { name: value })
          .first()
          .click({ timeout: 3000 })
          .catch(() => undefined);
      }
    },

    async select(field, optionLabel) {
      if (field.type === 'select') {
        await control(field.selector).selectOption({ label: optionLabel });
        return;
      }
      const option = field.options.find((candidate) => candidate.label === optionLabel);
      if (!option) throw new Error(`"${field.label}" has no option "${optionLabel}"`);
      await control(option.selector).check({ force: true });
    },

    async check(field) {
      await control(field.selector).check({ force: true });
    },

    async upload(field, filePath) {
      await control(field.selector).setInputFiles(filePath);
    },

    visibleText: () => page.locator('body').innerText(),

    count: (selector) => page.locator(selector).count(),

    async clickSubmit() {
      const selector = findSubmitSelector(await page.content());
      if (!selector) return false;
      await control(selector).click();
      return true;
    },

    async wait(ms) {
      await page.waitForTimeout(ms);
    },

    async screenshot(path) {
      await page.screenshot({ path, fullPage: true });
    },
  };
}

/** Some postings show the form only after one click on "Apply". */
async function revealForm(page: Page): Promise<void> {
  if ((await page.locator('input[type="email"], input[type="file"]').count()) > 0) return;
  const link = page
    .getByRole('link', { name: APPLY_LINK })
    .or(page.getByRole('button', { name: APPLY_LINK }));
  if ((await link.count()) === 0) return;
  await link.first().click();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
}

/**
 * Opens an application page in Chromium. Headless unless APPLY_HEADFUL=1, which shows the
 * window so the owner can take over at a hard stop. Playwright is imported lazily so that
 * nothing else breaks on a machine without browsers installed.
 */
export async function openApplicationPage(url: string): Promise<FormSession> {
  const { chromium } = await import('playwright');
  const headful = process.env.APPLY_HEADFUL === '1';
  const browser = await chromium.launch({ headless: !headful });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await revealForm(page);
    return {
      page: createPlaywrightFormPage(page),
      headful,
      close: () => browser.close(),
      waitUntilClosed: () =>
        new Promise<void>((resolve) => {
          if (!browser.isConnected()) resolve();
          else browser.once('disconnected', () => resolve());
        }),
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}
