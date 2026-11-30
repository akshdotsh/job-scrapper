// URL helpers shared by the ladder steps.
import { createHash } from 'node:crypto';

/**
 * An absolute https URL, or null. Relative URLs are resolved against `base`; plain http is
 * upgraded because apply links are shown to users; anything else (mailto:, javascript:) is refused.
 */
export function absoluteHttps(raw: string | null | undefined, base?: string): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = base ? new URL(value, base) : new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === 'http:') {
    if (url.port) return null; // an explicit http port will not answer TLS
    url.protocol = 'https:';
  }
  return url.protocol === 'https:' ? url.href : null;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Host without a leading "www.", for same-site comparisons. */
export function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}
