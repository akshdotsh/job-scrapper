import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '@/lib/auth';

export const metadata: Metadata = { title: 'Job no longer available' };

// Served with HTTP 410 by the request interceptor for jobs closed more than 30 days ago.
export default async function JobGonePage() {
  await requireSession();
  return (
    <main id="main" className="mx-auto w-full max-w-[720px] flex-1 px-4 py-12 md:px-6">
      <div className="card flex flex-col items-start gap-4 p-7">
        <h1 className="font-display text-[28px] font-semibold leading-tight">
          This job is no longer available
        </h1>
        <p className="text-base text-ink-3">
          The company closed this posting more than 30 days ago, so the page has been removed.
        </p>
        <Link href="/jobs" className="btn btn-primary">
          Search open jobs
        </Link>
      </div>
    </main>
  );
}
