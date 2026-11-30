import type { Metadata } from 'next';
import { contactEmail } from '@/lib/site';

export const metadata: Metadata = {
  title: 'About BranchRolesBot',
  description: 'What the BranchRoles crawler collects, how it behaves and how to opt out.',
  alternates: { canonical: '/bot' },
  robots: { index: true, follow: false },
};

// Public page: the crawler's User-Agent links here.
export default function BotPage() {
  const email = contactEmail();
  return (
    <main id="main" className="mx-auto w-full max-w-[760px] flex-1 px-4 py-8 md:px-6 md:py-12">
      <article className="card flex flex-col gap-6 p-6 md:p-8">
        <header className="flex flex-col gap-2">
          <h1 className="font-display text-[28px] font-semibold leading-tight md:text-[32px]">
            About BranchRolesBot
          </h1>
          <p className="text-base leading-relaxed text-ink-2">
            BranchRolesBot is the crawler behind BranchRoles, a private job-search tool run by one
            person. If you saw it in your server logs, this page explains what it was doing.
          </p>
        </header>

        <section aria-labelledby="collects" className="flex flex-col gap-2.5">
          <h2 id="collects" className="text-lg font-semibold">
            What it collects
          </h2>
          <ul className="list-disc space-y-1.5 pl-[22px] text-base leading-relaxed text-ink-2">
            <li>
              Public job postings from company careers pages and from the public job feeds of
              applicant tracking systems: the title, description, location, salary when it is
              stated, and the link to apply.
            </li>
            <li>Nothing behind a login, and no candidate or employee data.</li>
            <li>
              Every listing links straight back to the original posting. The link is free and is
              never hidden behind a sign-up.
            </li>
          </ul>
        </section>

        <section aria-labelledby="behaves" className="flex flex-col gap-2.5">
          <h2 id="behaves" className="text-lg font-semibold">
            How it behaves
          </h2>
          <ul className="list-disc space-y-1.5 pl-[22px] text-base leading-relaxed text-ink-2">
            <li>
              It reads <code>robots.txt</code> first and does not fetch anything that file
              disallows.
            </li>
            <li>
              It makes one request at a time to a domain and waits at least 2 seconds between
              requests.
            </li>
            <li>
              It identifies itself in the User-Agent header as BranchRolesBot, with a link to this
              page.
            </li>
            <li>
              It sends conditional requests, so a page that has not changed costs your server
              almost nothing.
            </li>
            <li>
              If your site answers 403 or 429, it stops and does not come back until the next day.
            </li>
            <li>It does not use proxies, does not solve CAPTCHAs and does not log in anywhere.</li>
          </ul>
        </section>

        <section aria-labelledby="optout" className="flex flex-col gap-2.5">
          <h2 id="optout" className="text-lg font-semibold">
            How to opt out
          </h2>
          <ul className="list-disc space-y-1.5 pl-[22px] text-base leading-relaxed text-ink-2">
            <li>
              Add a rule for <code>BranchRolesBot</code> to your <code>robots.txt</code>. The
              crawler follows it on its next visit.
            </li>
            <li>
              {email ? (
                <>
                  Or write to{' '}
                  <a className="link" href={`mailto:${email}`}>
                    {email}
                  </a>{' '}
                  from an address at your company. Your listings are removed and the crawler stops
                  visiting your site within a day.
                </>
              ) : (
                <>
                  Or write to the contact address given in the crawler&apos;s User-Agent header.
                  Your listings are removed and the crawler stops visiting your site within a day.
                </>
              )}
            </li>
          </ul>
        </section>
      </article>
    </main>
  );
}
