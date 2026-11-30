// Ladder step 4: load a careers page once in headless Chromium and record the JSON it requests.
// Not covered by tests (they never launch a browser); kept thin for that reason.
import { defaultUserAgent } from '@branchroles/adapters';
import { isPrivateHost } from './polite';
import type { BrowserCapture } from './types';

export interface PlaywrightCaptureOptions {
  userAgent?: string;
  /** Navigation timeout. Default 20 seconds. */
  timeoutMs?: number;
  /** JSON bodies larger than this are ignored. Default 2 MB. */
  maxBodyBytes?: number;
}

export function createPlaywrightCapture(options: PlaywrightCaptureOptions = {}): BrowserCapture {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;

  return {
    async capture(url) {
      // Imported here so the package loads on machines where no browser is installed.
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ headless: true });
      try {
        // A fresh context: no cookies, no stored logins, and our real name on every request.
        const context = await browser.newContext({
          userAgent: options.userAgent ?? defaultUserAgent(),
        });
        // The page URL comes from a public form: its scripts must not reach into our network.
        await context.route('**/*', (route) => {
          let host = '';
          try {
            host = new URL(route.request().url()).hostname;
          } catch {
            // an unparseable URL is treated like a private one
          }
          return isPrivateHost(host) ? route.abort() : route.continue();
        });

        const page = await context.newPage();
        const responses: { url: string; body: string }[] = [];
        const pending: Promise<void>[] = [];
        page.on('response', (response) => {
          const contentType = response.headers()['content-type'] ?? '';
          // Only GETs: a saved endpoint is later called with a plain GET.
          if (!/json/i.test(contentType) || response.request().method() !== 'GET') return;
          pending.push(
            response
              .text()
              .then((body) => {
                if (Buffer.byteLength(body) < maxBodyBytes) {
                  responses.push({ url: response.url(), body });
                }
              })
              .catch(() => undefined), // the body of a redirect or aborted request is gone
          );
        });

        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        // Job lists usually arrive by XHR after load; a page that never goes quiet is not an error.
        await page.waitForLoadState('networkidle', { timeout: timeoutMs }).catch(() => undefined);
        await Promise.allSettled(pending);
        return { html: await page.content(), responses };
      } finally {
        await browser.close();
      }
    },
  };
}
