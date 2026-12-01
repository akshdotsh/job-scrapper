// Server-rendered pieces shared by the job list, the preview pane and the job page.
import Link from 'next/link';
import type { JobListRow } from '@branchroles/db';
import { toggleSaveJob } from '@/lib/actions/jobs';
import {
  agoLong,
  agoShort,
  distanceLabel,
  initialOf,
  isOpenLong,
  placeLabel,
  postedLabel,
  remoteLabel,
  salaryAsWritten,
  salaryConverted,
  salaryShort,
  seniorityLabel,
  sourceLine,
} from '@/lib/format';
import type { JobDetail } from '@/lib/queries/job';
import { companyPath, jobPath, outPath } from '@/lib/urls';
import { BookmarkIcon } from './icons';

export function LogoTile({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, flexBasis: size, fontSize: Math.round(size * 0.42) }}
      className={`flex shrink-0 grow-0 items-center justify-center bg-tile font-display font-bold text-ink ${
        size >= 56 ? 'rounded-xl' : 'rounded-lg'
      }`}
    >
      {initialOf(name)}
    </span>
  );
}

export function StaleLabel() {
  return (
    <span className="inline-block rounded-md bg-yc-bg px-2 py-0.5 text-xs font-semibold text-yc-fg">
      Open 60+ days
    </span>
  );
}

function placeLine(job: JobListRow): string {
  return [placeLabel(job), distanceLabel(job.distanceKm)].filter(Boolean).join(' · ');
}

/** A row of the desktop result list. Selecting it changes `job=` in the URL. */
export function JobRow({
  job,
  href,
  selected,
  now,
}: {
  job: JobListRow;
  href: string;
  selected: boolean;
  now: Date;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={selected ? 'true' : undefined}
      className={`hidden w-full items-start gap-3 border-b border-line px-[18px] py-3.5 text-left text-ink md:flex ${
        selected ? 'bg-accent-tint' : 'bg-white hover:bg-canvas'
      }`}
    >
      <LogoTile name={job.companyName} />
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span
          className={`text-base font-semibold leading-[1.3] ${selected ? 'text-accent-dark' : 'text-ink'}`}
        >
          {job.title}
        </span>
        <span className="text-sm">{job.companyName}</span>
        <span className="text-sm text-muted">{placeLine(job)}</span>
        <span className="text-[13px] font-medium text-accent-dark">
          {salaryShort(job)} · checked {agoShort(job.lastSeenAt, now)}
        </span>
        {isOpenLong(job.firstSeenAt, now) ? (
          <span>
            <StaleLabel />
          </span>
        ) : null}
      </span>
    </Link>
  );
}

/** The phone version of a result: a card that goes straight to the job page. */
export function JobCard({ job, now }: { job: JobListRow; now: Date }) {
  const scope = remoteLabel(job.remoteScope, job.countries);
  return (
    <Link
      href={jobPath(job)}
      className="flex flex-col gap-2 rounded-card border border-line bg-white p-3.5 text-ink md:hidden"
    >
      <span className="flex items-center gap-3">
        <LogoTile name={job.companyName} size={40} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-base font-semibold leading-[1.3]">{job.title}</span>
          <span className="text-sm text-ink-3">
            {job.companyName} · {placeLine(job)}
          </span>
        </span>
      </span>
      <span className="flex flex-wrap gap-1.5 text-[13px] font-medium">
        {scope ? <span className="chip chip-accent !px-2 !py-1">{scope}</span> : null}
        <span className="chip !px-2 !py-1">{salaryShort(job)}</span>
        {job.ycBatch ? <span className="chip chip-yc !px-2 !py-1">YC {job.ycBatch}</span> : null}
        {isOpenLong(job.firstSeenAt, now) ? <StaleLabel /> : null}
      </span>
      <span className="text-xs text-muted">
        Checked {agoLong(job.lastSeenAt, now)} · posted{' '}
        {postedLabel(job.postedAt ?? job.firstSeenAt, now)}
      </span>
    </Link>
  );
}

export function Pagination({
  page,
  pages,
  hrefFor,
}: {
  page: number;
  pages: number;
  hrefFor: (page: number) => string;
}) {
  if (pages <= 1) return null;
  const wanted = new Set([1, pages, page - 1, page, page + 1]);
  const shown = [...wanted].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const base = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full px-3';
  return (
    <nav
      aria-label="Pages"
      className="flex flex-wrap justify-center gap-1.5 p-3 text-sm font-semibold"
    >
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} rel="prev" className={`${base} text-ink hover:bg-chip`}>
          Previous
        </Link>
      ) : null}
      {shown.map((p, index) => (
        <span key={p} className="flex items-center gap-1.5">
          {index > 0 && p - (shown[index - 1] ?? p) > 1 ? (
            <span aria-hidden="true" className="px-1 text-muted">
              …
            </span>
          ) : null}
          <Link
            href={hrefFor(p)}
            aria-current={p === page ? 'page' : undefined}
            aria-label={`Page ${p}`}
            className={`${base} ${p === page ? 'bg-ink text-white' : 'text-ink hover:bg-chip'}`}
          >
            {p}
          </Link>
        </span>
      ))}
      {page < pages ? (
        <Link href={hrefFor(page + 1)} rel="next" className={`${base} text-ink hover:bg-chip`}>
          Next
        </Link>
      ) : null}
    </nav>
  );
}

export function SaveJobForm({
  publicId,
  saved,
  className = 'btn btn-outline',
}: {
  publicId: string;
  saved: boolean;
  className?: string;
}) {
  return (
    <form action={toggleSaveJob}>
      <input type="hidden" name="publicId" value={publicId} />
      <button type="submit" aria-pressed={saved} className={className}>
        <BookmarkIcon filled={saved} />
        {saved ? 'Saved' : 'Save'}
      </button>
    </form>
  );
}

export function Description({ html }: { html: string }) {
  // Sanitised by the normaliser at ingest; rendered as the employer wrote it.
  return <div className="prose-job" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The selected job, on the right of the search results. */
export function JobPreview({
  job,
  now,
  exploreHref,
}: {
  job: JobDetail;
  now: Date;
  exploreHref: string;
}) {
  const mode = remoteLabel(job.remoteScope, job.countries);
  const level = seniorityLabel(job.seniority);
  const converted = salaryConverted(job);
  const place = [placeLabel(job), distanceLabel(job.distanceKm)].filter(Boolean).join(' · ');
  return (
    <article
      aria-label="Selected job"
      className="card hidden min-w-0 flex-[999_1_520px] flex-col gap-[18px] p-7 md:flex"
    >
      <div className="flex flex-wrap items-center gap-4">
        <LogoTile name={job.companyName} size={60} />
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
          <h2 className="font-display text-[28px] font-semibold leading-[1.2]">{job.title}</h2>
          <p className="text-[15px] text-ink-3">
            <Link href={companyPath(job.companySlug)} className="link">
              {job.companyName}
            </Link>{' '}
            · {place}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 text-sm font-medium">
        {mode ? <span className="chip chip-accent">{mode}</span> : null}
        <span className="chip">{salaryAsWritten(job)}</span>
        {converted ? <span className="chip">{converted}</span> : null}
        {level ? <span className="chip">{level}</span> : null}
        {job.ycBatch ? <span className="chip chip-yc">YC {job.ycBatch}</span> : null}
        <span className="chip">Posted {postedLabel(job.postedAt ?? job.firstSeenAt, now)}</span>
        {isOpenLong(job.firstSeenAt, now) ? (
          <span className="chip chip-yc">Open 60+ days</span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <a
          href={outPath(job.publicId)}
          rel="noopener"
          className="btn btn-primary !px-[26px] !text-base"
        >
          Apply on company site
        </a>
        <SaveJobForm
          publicId={job.publicId}
          saved={job.saved}
          className="btn btn-outline !text-base"
        />
        <Link
          href={exploreHref}
          className="link inline-flex min-h-11 items-center px-2 text-[15px]"
        >
          See related roles as a graph
        </Link>
      </div>
      <p className="text-[13px] text-muted">
        Source: {sourceLine(job)}. Checked {agoShort(job.lastSeenAt, now)}. Free link, no account
        needed.
      </p>
      <hr className="w-full border-0 border-t border-line" />
      <div className="flex flex-col gap-3">
        <h3 className="text-lg font-semibold text-ink">About the job</h3>
        <Description html={job.descriptionHtml} />
      </div>
      <Link href={jobPath(job)} className="link self-start py-2 text-[15px]">
        Open full job page
      </Link>
    </article>
  );
}
