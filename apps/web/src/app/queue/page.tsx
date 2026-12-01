import type { Metadata } from 'next';
import Link from 'next/link';
import { getDb } from '@branchroles/db';
import {
  answerAction,
  approveEmailAction,
  approveFormAction,
  saveDraftAction,
  setContactAction,
  skipAction,
} from '@/lib/actions/queue';
import { requireSession } from '@/lib/auth';
import { experienceLabel, placeLabel, remoteLabel, salaryShort } from '@/lib/format';
import { getQueue, scoreReasonLines, type QueueItem } from '@/lib/queries/queue';
import { jobPath } from '@/lib/urls';

export const metadata: Metadata = { title: 'Queue' };

const NOTICES: Record<string, { text: string; bad?: boolean }> = {
  draft_saved: { text: 'Draft saved. It needs approving again before it can be sent.' },
  draft_invalid: { text: 'The draft was not saved: it needs a subject and a body.', bad: true },
  email_approved: { text: 'Email approved. The worker sends it within the sending rules.' },
  email_not_ready: {
    text: 'Not approved: the email needs a subject, a body and a contact first.',
    bad: true,
  },
  form_approved: { text: 'Form approved. The worker will submit it.' },
  form_not_ready: { text: 'Not approved: there is no filled form to look at yet.', bad: true },
  skipped: { text: 'Application skipped.' },
  contact_saved: { text: 'Contact saved. Approve the email again to send to this address.' },
  contact_invalid: { text: 'That does not look like an email address.', bad: true },
  contact_suppressed: {
    text: 'That address is on the do-not-email list (it bounced, replied or asked to stop).',
    bad: true,
  },
  answer_saved: { text: 'Answer saved to your profile. The application is queued again.' },
  answer_needs_profile: {
    text: 'The answer was not saved: fill in your profile first, because answers are kept there.',
    bad: true,
  },
  answer_failed: {
    text: 'The answer could not be saved. The stored profile may need saving again on the Profile page.',
    bad: true,
  },
  answer_invalid: { text: 'Write an answer before saving.', bad: true },
  not_found: { text: 'That application is no longer in the queue.', bad: true },
};

const STATUS_LABELS: Record<string, string> = {
  queued: 'Queued',
  needs_input: 'Needs your input',
  approved: 'Approved',
};

const SOURCE_LABELS: Record<string, string> = {
  posting: 'from the posting',
  hiring_manager: 'named hiring manager',
  company_page: 'from the company site',
  pattern_verified: 'address pattern, verified',
  manual: 'added by you',
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function Application({
  item,
  notice,
}: {
  item: QueueItem;
  notice: (typeof NOTICES)[string] | null;
}) {
  const { reasons, missing } = scoreReasonLines(item.scoreReasons);
  const hasDraft = Boolean(item.emailSubject?.trim() && item.emailBody?.trim());
  const canApproveEmail = hasDraft && item.contact !== null && item.status !== 'needs_input';
  const draftForm = `draft-${item.id}`;
  const mode = remoteLabel(item.job.remoteScope);

  return (
    <li id={`app-${item.id}`} className="card flex scroll-mt-4 flex-col gap-4 p-5">
      {notice ? (
        <p
          role="status"
          className={`rounded-lg px-3.5 py-2.5 text-[15px] font-medium ${
            notice.bad ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent-dark'
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="text-[17px] font-semibold">
          {item.job.title} · {item.job.companyName}
        </h2>
        <span className="chip chip-accent !py-0.5 text-[13px] font-semibold">
          Score {item.score}
        </span>
        <span
          className={`chip !py-0.5 text-[13px] font-semibold ${item.status === 'needs_input' ? 'chip-yc' : ''}`}
        >
          {STATUS_LABELS[item.status] ?? item.status}
        </span>
        {item.emailApproved ? (
          <span className="chip chip-accent !py-0.5 text-[13px] font-semibold">Email approved</span>
        ) : null}
        {item.formApproved ? (
          <span className="chip chip-accent !py-0.5 text-[13px] font-semibold">Form approved</span>
        ) : null}
        {item.job.closedAt ? (
          <span className="chip chip-yc !py-0.5 text-[13px] font-semibold">Job has closed</span>
        ) : null}
      </div>

      {item.status === 'needs_input' ? (
        <form
          action={answerAction}
          className="flex flex-col gap-2.5 rounded-lg border border-yc-fg/30 bg-yc-bg/50 p-4"
        >
          <input type="hidden" name="id" value={item.id} />
          <p className="text-[13px] font-semibold text-yc-fg">The agent needs an answer from you</p>
          <label htmlFor={`answer-${item.id}`} className="text-[15px] font-medium text-ink">
            {item.needsInputQuestion?.trim() || 'The agent could not finish this one on its own.'}
          </label>
          <textarea id={`answer-${item.id}`} name="answer" rows={3} required className="field" />
          <p className="text-[13px] text-muted">
            Your answer is added to your profile, so the agent can use it for other applications.
          </p>
          <button type="submit" className="btn btn-primary self-start">
            Save answer
          </button>
        </form>
      ) : null}

      <div className="flex flex-wrap items-start gap-5">
        <section aria-label="Draft email" className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
          <form id={draftForm} action={saveDraftAction} className="flex flex-col gap-3">
            <input type="hidden" name="id" value={item.id} />
            <div>
              <label htmlFor={`subject-${item.id}`} className="field-label">
                Subject
              </label>
              <input
                id={`subject-${item.id}`}
                name="subject"
                type="text"
                defaultValue={item.emailSubject ?? ''}
                className="field"
              />
            </div>
            <div>
              <label htmlFor={`body-${item.id}`} className="field-label">
                Email body
              </label>
              <textarea
                id={`body-${item.id}`}
                name="body"
                rows={10}
                defaultValue={item.emailBody ?? ''}
                className="field font-sans leading-relaxed"
              />
            </div>
            {!hasDraft ? (
              <p className="text-[13px] text-muted">
                No draft yet. The worker writes one once there is a verified contact, or you can
                write it here.
              </p>
            ) : null}
          </form>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="submit"
              form={draftForm}
              formAction={approveEmailAction}
              disabled={!canApproveEmail}
              className="btn btn-primary disabled:opacity-60"
            >
              Approve email
            </button>
            <button type="submit" form={draftForm} className="btn btn-outline">
              Save edits
            </button>
            <form action={approveFormAction}>
              <input type="hidden" name="id" value={item.id} />
              <button
                type="submit"
                disabled={!item.hasScreenshot || item.formApproved || item.status === 'needs_input'}
                className="btn btn-outline disabled:opacity-60"
              >
                {item.formApproved ? 'Form approved' : 'Approve form'}
              </button>
            </form>
            <form action={skipAction}>
              <input type="hidden" name="id" value={item.id} />
              <button type="submit" className="btn btn-plain">
                Skip
              </button>
            </form>
          </div>
          {!canApproveEmail && item.status !== 'needs_input' ? (
            <p className="text-[13px] text-muted">
              Approve email unlocks when there is a draft and a contact.
            </p>
          ) : null}

          <div className="flex flex-col gap-2.5 rounded-lg border border-line p-4">
            <h3 className="text-sm font-semibold">Contact</h3>
            {item.contact ? (
              <p className="text-[15px]">
                {item.contact.name ? `${item.contact.name}, ` : ''}
                <span className="break-all font-medium">{item.contact.email}</span>
                <span className="block text-[13px] text-muted">
                  {item.contact.role ? `${item.contact.role} · ` : ''}
                  {SOURCE_LABELS[item.contact.source] ?? item.contact.source}
                  {item.contact.verified ? ' · verified' : ' · not verified'}
                </span>
              </p>
            ) : (
              <p className="text-[15px] text-ink-3">
                No contact found. Without one the agent applies through the form only.
              </p>
            )}
            <form action={setContactAction} className="flex flex-wrap items-end gap-2.5">
              <input type="hidden" name="id" value={item.id} />
              <div className="min-w-0 flex-[1_1_150px]">
                <label htmlFor={`contact-name-${item.id}`} className="field-label">
                  Name
                </label>
                <input
                  id={`contact-name-${item.id}`}
                  name="name"
                  type="text"
                  autoComplete="off"
                  className="field"
                />
              </div>
              <div className="min-w-0 flex-[2_1_220px]">
                <label htmlFor={`contact-email-${item.id}`} className="field-label">
                  Email you found yourself
                </label>
                <input
                  id={`contact-email-${item.id}`}
                  name="email"
                  type="email"
                  required
                  autoComplete="off"
                  className="field"
                />
              </div>
              <button type="submit" className="btn btn-plain">
                Use this contact
              </button>
            </form>
          </div>
        </section>

        <section aria-label="Job" className="flex min-w-0 flex-[1_1_360px] flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Link href={jobPath({ ...item.job })} className="link text-base">
              {item.job.title}
            </Link>
            <p className="text-sm text-ink-3">
              {item.job.companyName} · {placeLabel({ ...item.job, city: null })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-[13px] font-medium">
            {mode ? <span className="chip chip-accent !py-1">{mode}</span> : null}
            <span className="chip !py-1">{salaryShort(item.job)}</span>
            <span className="chip !py-1">
              Experience: {experienceLabel(item.job.minYears, item.job.maxYears)}
            </span>
          </div>
          {reasons.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold">Why it scored {item.score}</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink-2">
                {reasons.map((reason, index) => (
                  <li key={index}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {missing.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold">Requirements your profile does not show</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink-2">
                {missing.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {item.job.techTags.length > 0 ? (
            <p className="text-[13px] text-muted">Tech: {item.job.techTags.join(', ')}</p>
          ) : null}
          <p className="text-sm leading-relaxed text-ink-3">
            {item.job.excerpt}
            {item.job.excerpt.length >= 600 ? '...' : ''}
          </p>
          {item.hasScreenshot ? (
            <figure className="flex flex-col gap-2">
              <figcaption className="text-sm font-semibold">Filled application form</figcaption>
              <a
                href={`/queue/screenshot/${item.id}`}
                className="block overflow-hidden rounded-lg border border-line"
              >
                {/* A private file served by an authenticated route; next/image is not used on purpose. */}
                <img
                  src={`/queue/screenshot/${item.id}`}
                  alt={`Screenshot of the filled application form for ${item.job.title} at ${item.job.companyName}`}
                  loading="lazy"
                  className="max-h-[520px] w-full object-contain object-top"
                />
              </a>
            </figure>
          ) : null}
        </section>
      </div>
    </li>
  );
}

export default async function QueuePage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession('/queue');
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const notice = NOTICES[one(params.notice) ?? ''] ?? null;
  const noticeApp = Number(one(params.app) ?? '0');
  const items = await getQueue(getDb());
  const noticeShownInline = notice !== null && items.some((item) => item.id === noticeApp);

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[26px] font-semibold leading-tight">Queue</h1>
          <p className="text-[15px] text-ink-3">
            {items.length === 0
              ? 'Nothing is waiting for you.'
              : `${items.length} waiting, highest score first. Nothing is sent until you approve it.`}
          </p>
        </div>
        <Link href="/pipeline" className="btn btn-outline">
          See the pipeline
        </Link>
      </div>

      {notice && !noticeShownInline ? (
        <p
          role="status"
          className={`rounded-card px-4 py-3 text-[15px] font-medium ${
            notice.bad ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent-dark'
          }`}
        >
          {notice.text}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="card flex flex-col items-start gap-3 p-5">
          <h2 className="text-base font-semibold">The queue is empty</h2>
          <p className="text-[15px] text-ink-3">
            Applications appear here after the worker scores new jobs against your profile and
            target rules.
          </p>
          <Link href="/profile" className="btn btn-primary">
            Check your profile
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((item) => (
            <Application
              key={item.id}
              item={item}
              notice={noticeShownInline && item.id === noticeApp ? notice : null}
            />
          ))}
        </ul>
      )}
    </main>
  );
}
