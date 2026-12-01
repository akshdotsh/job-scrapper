import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { cache } from 'react';
import { getDb } from '@branchroles/db';
import { Description, LogoTile, SaveJobForm } from '@/components/job-ui';
import { saveSearch } from '@/lib/actions/jobs';
import { requireSession } from '@/lib/auth';
import {
  agoLong,
  categoryLabel,
  employmentLabel,
  experienceLabel,
  formatDate,
  hiresFrom,
  isOpenLong,
  placeLabel,
  plural,
  postedLabel,
  remoteLabel,
  salaryAsWritten,
  salaryConverted,
  salaryShort,
  seniorityLabel,
  sourceLine,
  visaLabel,
} from '@/lib/format';
import { buildJobPostingJsonLd, serializeJsonLd } from '@/lib/jsonld';
import {
  closedLongAgo,
  getAlsoListedOn,
  getJobById,
  getJobByPublicId,
  getSimilarJobs,
} from '@/lib/queries/job';
import { siteUrl } from '@/lib/site';
import { companyPath, jobPath, outPath, pillUrl, publicIdFromSlug } from '@/lib/urls';

type Params = Promise<{ company: string; slug: string }>;

const loadJob = cache(async (publicId: string) => getJobByPublicId(getDb(), publicId));

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const publicId = publicIdFromSlug(slug);
  const job = publicId ? await loadJob(publicId) : null;
  if (!job || job.companyOptOut) return { title: 'Job not found' };
  return {
    title: `${job.title} at ${job.companyName}`,
    description: `${job.title} at ${job.companyName}. ${placeLabel(job)}. ${salaryShort(job)}.`,
    alternates: { canonical: jobPath(job) },
  };
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </>
  );
}

export default async function JobPage({ params }: { params: Params }) {
  const { company, slug } = await params;
  await requireSession(`/job/${company}/${slug}`);

  const publicId = publicIdFromSlug(slug);
  const job = publicId ? await loadJob(publicId) : null;
  if (!job || job.companyOptOut) notFound();

  const db = getDb();
  // A hidden duplicate sends the visitor to the one canonical posting.
  if (job.canonicalJobId !== null) {
    const canonical = await getJobById(db, job.canonicalJobId);
    if (!canonical || canonical.companyOptOut) notFound();
    permanentRedirect(jobPath(canonical));
  }
  const canonicalPath = jobPath(job);
  if (`/job/${company}/${slug}` !== canonicalPath) permanentRedirect(canonicalPath);
  // Closed more than 30 days ago is 410 Gone, answered by the request interceptor.
  if (closedLongAgo(job.closedAt)) notFound();

  const now = new Date();
  const closed = job.closedAt !== null;
  const [similar, alsoOn] = await Promise.all([
    getSimilarJobs(db, job),
    getAlsoListedOn(db, job.id),
  ]);

  const mode = remoteLabel(job.remoteScope, job.countries);
  const level = seniorityLabel(job.seniority);
  const employment = employmentLabel(job.employmentType);
  const converted = salaryConverted(job);
  const likeThis = pillUrl('/jobs', {
    ...(job.category ? { category: job.category } : {}),
    ...(job.techTags[0] ? { skill: job.techTags[0] } : {}),
  });
  const backHref = job.category ? pillUrl('/jobs', { category: job.category }) : '/jobs';
  const backLabel = job.category
    ? `Back to ${categoryLabel(job.category).toLowerCase()} jobs`
    : 'Back to all jobs';
  const jsonLd = buildJobPostingJsonLd(
    { ...job, companyWebsite: job.companyWebsite },
    `${siteUrl()}${canonicalPath}`,
  );

  const applyButton = (label: string, extra = '') =>
    closed ? null : (
      <a
        href={outPath(job.publicId)}
        rel="noopener"
        className={`inline-flex min-h-[52px] items-center justify-center rounded-lg bg-accent px-6 text-center text-base font-semibold text-white hover:bg-accent-dark ${extra}`}
      >
        {label}
      </a>
    );

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <main
        id="main"
        className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col gap-5 px-4 pb-12 pt-4 md:px-6 md:pt-6"
      >
        <Link href={backHref} className="link self-start py-2 text-sm !font-medium">
          {backLabel}
        </Link>

        {closed ? (
          <div
            role="status"
            className="rounded-card border border-yc-fg/30 bg-yc-bg px-5 py-4 text-yc-fg"
          >
            <p className="text-base font-semibold">This job has closed</p>
            <p className="text-[15px]">
              It was last seen open on {formatDate(job.lastSeenAt)}. Similar open roles are listed
              beside it.
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-start gap-7">
          <article className="card flex min-w-0 flex-[999_1_560px] flex-col gap-[22px] p-5 md:p-8">
            <div className="flex flex-wrap items-center gap-4">
              <LogoTile name={job.companyName} size={64} />
              <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-1.5">
                <h1 className="font-display text-[26px] font-semibold leading-[1.2] md:text-[32px]">
                  {job.title}
                </h1>
                <p className="text-base text-ink-3">
                  <Link href={companyPath(job.companySlug)} className="link">
                    {job.companyName}
                  </Link>{' '}
                  · {placeLabel(job)} · {plural(job.companyOpenRoles, 'open role')}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 text-sm font-medium">
              {mode ? <span className="chip chip-accent">{mode}</span> : null}
              <span className="chip">{salaryAsWritten(job)}</span>
              {job.ycBatch ? <span className="chip chip-yc">YC {job.ycBatch}</span> : null}
              {level ? <span className="chip">{level}</span> : null}
              {employment ? <span className="chip">{employment}</span> : null}
              {!closed && isOpenLong(job.firstSeenAt, now) ? (
                <span className="chip chip-yc">Open 60+ days</span>
              ) : null}
            </div>
            {job.techTags.length > 0 ? (
              <ul aria-label="Tech stack" className="flex flex-wrap gap-2 text-[13px] text-ink-3">
                {job.techTags.map((tag) => (
                  <li key={tag}>
                    <Link
                      href={pillUrl('/jobs', { skill: tag })}
                      className="inline-flex min-h-8 items-center rounded-full border border-line-strong px-2.5 hover:bg-chip"
                    >
                      {tag}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            <hr className="border-0 border-t border-line" />
            <div className="flex flex-col gap-3.5">
              <h2 className="text-lg font-semibold">About the role</h2>
              <Description html={job.descriptionHtml} />
            </div>
            {closed ? null : (
              <div className="flex flex-wrap items-center gap-3 pt-1.5">
                {applyButton(`Apply on ${job.companyName} site`)}
                <span className="text-sm text-muted">Free. No account needed.</span>
              </div>
            )}
          </article>

          <aside aria-label="Job facts" className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
            <div className="card flex flex-col gap-4 p-[22px]">
              {applyButton('Apply on company site')}
              <div className="flex gap-2.5">
                <div className="flex-1 [&>form]:contents">
                  <SaveJobForm
                    publicId={job.publicId}
                    saved={job.saved}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-line-strong bg-white px-2.5 text-sm font-semibold text-ink hover:bg-chip"
                  />
                </div>
                <Link
                  href={likeThis}
                  className="inline-flex min-h-11 flex-1 items-center justify-center rounded-lg border border-line-strong bg-white px-2.5 text-sm font-semibold text-ink hover:bg-chip"
                >
                  Jobs like this
                </Link>
              </div>
              <dl className="grid grid-cols-2 gap-x-3.5 gap-y-3 text-sm">
                <dt className="text-muted">Status</dt>
                <dd className={`font-semibold ${closed ? 'text-danger' : 'text-accent-dark'}`}>
                  {closed
                    ? `Closed ${job.closedAt ? formatDate(job.closedAt) : ''}`
                    : `Open, checked ${agoLong(job.lastSeenAt, now)}`}
                </dd>
                <Fact label="Posted">
                  {(() => {
                    const posted = postedLabel(job.postedAt ?? job.firstSeenAt, now);
                    return posted.charAt(0).toUpperCase() + posted.slice(1);
                  })()}
                </Fact>
                <Fact label="Source">{sourceLine(job)}</Fact>
                {alsoOn.length > 0 ? <Fact label="Also listed on">{alsoOn.join(', ')}</Fact> : null}
                <Fact label="Hires from">{hiresFrom(job)}</Fact>
                <Fact label="Experience">{experienceLabel(job.minYears, job.maxYears)}</Fact>
                <Fact label="Salary">{salaryAsWritten(job)}</Fact>
                {converted ? <Fact label="Salary in INR">{converted}</Fact> : null}
                <Fact label="Visa">{visaLabel(job)}</Fact>
              </dl>
              {job.limitEvidence ? (
                <p className="border-t border-line pt-3 text-[13px] leading-snug text-muted">
                  From the posting: &ldquo;{job.limitEvidence}&rdquo;
                </p>
              ) : null}
            </div>

            <div className="card flex flex-col gap-3.5 p-[22px]">
              <h2 className="text-base font-semibold">Similar open roles</h2>
              {similar.length === 0 ? (
                <p className="text-sm text-muted">No similar roles are open right now.</p>
              ) : (
                <ul className="flex flex-col">
                  {similar.map((other, index) => (
                    <li
                      key={other.publicId}
                      className={index > 0 ? 'mt-2 border-t border-line pt-2' : ''}
                    >
                      <Link
                        href={jobPath(other)}
                        className="flex min-h-11 flex-col justify-center gap-[3px] py-1.5"
                      >
                        <span className="text-[15px] font-semibold text-ink">{other.title}</span>
                        <span className="text-[13px] text-muted">
                          {other.companyName} · {salaryShort(other)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-col gap-3 rounded-card bg-navy p-[22px] text-white">
              <h2 className="text-base font-semibold">Get roles like this by email</h2>
              <p className="text-sm leading-normal text-slate-300">
                New matches arrive within an hour of the company posting them.
              </p>
              <form action={saveSearch} className="contents">
                {job.category ? <input type="hidden" name="category" value={job.category} /> : null}
                {job.techTags[0] ? (
                  <input type="hidden" name="skill" value={job.techTags[0]} />
                ) : null}
                <button
                  type="submit"
                  className="min-h-11 rounded-lg bg-white px-4 text-[15px] font-semibold text-navy hover:bg-slate-100"
                >
                  Create alert
                </button>
              </form>
            </div>
          </aside>
        </div>
      </main>

      <footer className="border-t border-line bg-white">
        <p className="mx-auto max-w-[1200px] px-4 py-5 text-sm leading-normal text-muted md:px-6">
          This listing was collected from the employer&apos;s public careers page. Is it yours?{' '}
          <Link href="/bot" className="link">
            Ask for removal
          </Link>
          .
        </p>
      </footer>
    </>
  );
}
