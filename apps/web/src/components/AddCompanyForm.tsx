'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { addCompanyAction, type AddCompanyState } from '@/lib/actions/add-company';

const START: AddCompanyState = { step: 'form', error: null, name: '', website: '' };

function PagesChecked({ pages }: { pages: string[] }) {
  if (pages.length === 0) return null;
  return (
    <details className="text-sm text-ink-3">
      <summary className="flex min-h-11 items-center font-semibold text-accent-dark">
        Pages checked ({pages.length})
      </summary>
      <ul className="list-disc space-y-1 pl-5">
        {pages.map((page) => (
          <li key={page} className="break-all">
            {page}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AddCompanyForm() {
  const [state, formAction, pending] = useActionState(addCompanyAction, START);

  if (state.step === 'added') {
    return (
      <div className="card flex flex-col items-start gap-3 p-5">
        <h2 className="text-[17px] font-semibold">
          {state.alreadyThere ? 'That source was already on the list' : 'Company added'}
        </h2>
        <p className="text-[15px] text-ink-2">
          {state.companyName} · source: {state.sourceLabel}. Its jobs appear after the next sync.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <Link href={`/company/${state.companySlug}`} className="btn btn-primary">
            Open the company page
          </Link>
          <form action={formAction}>
            <input type="hidden" name="intent" value="reset" />
            <button type="submit" className="btn btn-plain">
              Add another
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form action={formAction} className="card flex flex-col gap-4 p-5">
        <input type="hidden" name="intent" value="detect" />
        {state.step === 'form' && state.error ? (
          <p
            role="alert"
            className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[15px] text-danger"
          >
            {state.error}
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="add-name" className="field-label">
              Company name
            </label>
            <input
              id="add-name"
              name="name"
              type="text"
              required
              defaultValue={state.name}
              autoComplete="off"
              className="field"
            />
          </div>
          <div>
            <label htmlFor="add-website" className="field-label">
              Website
            </label>
            <input
              id="add-website"
              name="website"
              type="text"
              inputMode="url"
              required
              defaultValue={state.website}
              placeholder="https://example.com"
              autoComplete="off"
              className="field"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className="btn btn-primary">
            {pending ? 'Checking the site' : 'Find its job board'}
          </button>
          <p role="status" className="text-sm text-muted">
            {pending
              ? 'Reading the careers pages politely, two seconds apart. This can take up to a minute.'
              : 'The site and its careers pages are checked for a supported job board.'}
          </p>
        </div>
      </form>

      {state.step === 'found' ? (
        <form action={formAction} className="card flex flex-col gap-3 p-5">
          <input type="hidden" name="intent" value="confirm" />
          <input type="hidden" name="name" value={state.name} />
          <input type="hidden" name="website" value={state.website} />
          <input type="hidden" name="provider" value={state.provider} />
          <input type="hidden" name="slug" value={state.slug ?? ''} />
          <input type="hidden" name="url" value={state.url ?? ''} />
          <h2 className="text-[17px] font-semibold">Found a job board</h2>
          {state.error ? (
            <p
              role="alert"
              className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[15px] text-danger"
            >
              {state.error}
            </p>
          ) : null}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[15px]">
            <dt className="text-muted">Company</dt>
            <dd className="font-medium">{state.name}</dd>
            <dt className="text-muted">Provider</dt>
            <dd className="font-medium">{state.providerName}</dd>
            <dt className="text-muted">{state.slug ? 'Slug' : 'Board address'}</dt>
            <dd className="break-all font-medium">{state.slug ?? state.url}</dd>
            <dt className="text-muted">Jobs in the feed</dt>
            <dd className="font-medium">{state.jobCount}</dd>
            <dt className="text-muted">Found by</dt>
            <dd className="font-medium">
              {state.via === 'page' ? 'a link on the site' : 'trying likely slugs'}
            </dd>
          </dl>
          <PagesChecked pages={state.pagesChecked} />
          <button type="submit" disabled={pending} className="btn btn-primary self-start">
            {pending ? 'Adding' : 'Add this company'}
          </button>
        </form>
      ) : null}

      {state.step === 'not_found' ? (
        <form action={formAction} className="card flex flex-col gap-3 p-5">
          <input type="hidden" name="intent" value="custom" />
          <input type="hidden" name="name" value={state.name} />
          <input type="hidden" name="website" value={state.website} />
          <input type="hidden" name="submissionId" value={state.submissionId} />
          <h2 className="text-[17px] font-semibold">No supported job board found</h2>
          <p className="text-[15px] text-ink-2">
            {state.name} was saved as a pending submission. Reason: {state.note}
          </p>
          <PagesChecked pages={state.pagesChecked} />
          {state.error ? (
            <p
              role="alert"
              className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[15px] text-danger"
            >
              {state.error}
            </p>
          ) : null}
          <div>
            <label htmlFor="add-careers" className="field-label">
              Add its careers page as a custom source instead
            </label>
            <input
              id="add-careers"
              name="careersUrl"
              type="url"
              required
              placeholder="https://example.com/careers"
              autoComplete="off"
              className="field"
            />
            <p className="mt-1 text-[13px] text-muted">
              The crawler reads that page for job postings on each sync.
            </p>
          </div>
          <button type="submit" disabled={pending} className="btn btn-outline self-start">
            {pending ? 'Adding' : 'Add as a custom careers page'}
          </button>
        </form>
      ) : null}
    </div>
  );
}
