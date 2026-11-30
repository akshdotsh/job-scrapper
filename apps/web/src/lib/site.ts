// Site-wide settings read from the environment.

/** Public address of the site, for canonical URLs and JSON-LD. No trailing slash. */
export function siteUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.SITE_URL?.trim();
  if (raw && /^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, '');
  return 'http://localhost:3000';
}

/** Where a company can write to opt out of the crawler. Shown on /bot. */
export function contactEmail(env: Record<string, string | undefined> = process.env): string | null {
  const email = env.CONTACT_EMAIL?.trim();
  return email && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email) ? email : null;
}
