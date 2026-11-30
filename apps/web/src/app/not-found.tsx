import Link from 'next/link';

export default function NotFound() {
  return (
    <main id="main" className="mx-auto w-full max-w-[720px] flex-1 px-4 py-12 md:px-6">
      <div className="card flex flex-col items-start gap-4 p-7">
        <h1 className="font-display text-[28px] font-semibold leading-tight">Page not found</h1>
        <p className="text-base text-ink-3">
          Nothing lives at this address. The job may have been removed, or the link is mistyped.
        </p>
        <Link href="/jobs" className="btn btn-primary">
          Search jobs
        </Link>
      </div>
    </main>
  );
}
