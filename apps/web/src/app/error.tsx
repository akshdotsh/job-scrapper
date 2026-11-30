'use client';

import Link from 'next/link';
import { useEffect } from 'react';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  return (
    <main id="main" className="mx-auto w-full max-w-[720px] flex-1 px-4 py-12 md:px-6">
      <div role="alert" className="card flex flex-col items-start gap-4 p-7">
        <h1 className="font-display text-[28px] font-semibold leading-tight">
          Something went wrong
        </h1>
        <p className="text-base text-ink-3">
          The page could not be loaded. If the database is not running, start it and try again.
        </p>
        {digest ? <p className="text-sm text-muted">Reference: {digest}</p> : null}
        <div className="flex flex-wrap gap-2.5">
          <button type="button" onClick={() => retry()} className="btn btn-primary">
            Try again
          </button>
          <Link href="/" className="btn btn-plain">
            Go to the home page
          </Link>
        </div>
      </div>
    </main>
  );
}
