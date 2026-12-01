import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import { toJobPreview } from '../src/lib/job-preview';
import {
  countCompanies,
  getCompanyBySlug,
  getHiringTrend,
  getTechStack,
  listCompanies,
} from '../src/lib/queries/company';
import {
  getDailyJobCounts,
  getFailingSources,
  getHealthTotals,
  getSourcesByStatus,
  openJobsDrop,
} from '../src/lib/queries/health';
import {
  getAlsoListedOn,
  getJobByPublicId,
  getOpenJob,
  getOutTarget,
  getSimilarJobs,
  isJobGone,
  recordOutClick,
  toggleSavedJob,
} from '../src/lib/queries/job';
import {
  approveEmail,
  approveForm,
  getPipeline,
  getQueue,
  getStatusCounts,
  getSuppressionCounts,
  getWaitingQuestion,
  getWeeklyReplyRate,
  moveApplication,
  saveDraft,
  scoreReasonLines,
  setManualContact,
  skipApplication,
} from '../src/lib/queries/queue';
import { findJobs } from '../src/lib/queries/rows';
import {
  addCompanyWithSource,
  createSavedSearch,
  deleteSavedSearch,
  getActiveProviders,
  getCategoryCounts,
  listSavedSearches,
  recordSubmission,
  setSavedSearchChannel,
} from '../src/lib/queries/site';
import { addCompany, addJob, addSource, daysAgo, hoursAgo } from './helpers';

let t: TestDb;
const ids: Record<string, { id: number; publicId: string }> = {};
let kestrel = 0;
let kestrelSource = 0;

beforeAll(async () => {
  t = await createTestDb();
  const { db } = t;

  kestrel = await addCompany(db, { name: 'Kestrel Labs', slug: 'kestrel-labs', ycBatch: 'W24' });
  kestrelSource = await addSource(db, {
    companyId: kestrel,
    provider: 'ashby',
    slug: 'kestrel',
    lastSuccessAt: hoursAgo(2),
  });
  const northwind = await addCompany(db, { name: 'Northwind Health', slug: 'northwind-health' });
  const northwindSource = await addSource(db, {
    companyId: northwind,
    provider: 'greenhouse',
    slug: 'northwind',
    status: 'failing',
    consecutiveFailures: 5,
    lastSuccessAt: daysAgo(6),
  });
  const board = await addSource(db, {
    companyId: null,
    provider: 'remoteok',
    kind: 'board',
    slug: 'remoteok-feed',
    attribution: 'Remote OK',
    consecutiveFailures: 2,
    lastSuccessAt: daysAgo(1),
  });

  // Ten jobs first seen three days ago; three of them closed two hours ago.
  ids.senior = await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Senior Backend Engineer',
    publicId: 'k3s7r9l2',
    techTags: ['Go', 'PostgreSQL', 'Kubernetes'],
    seniority: 'senior',
    remoteScope: 'worldwide',
    salaryMin: 120_000,
    salaryMax: 160_000,
    salaryCurrency: 'USD',
    salaryPeriod: 'year',
    locationText: 'Remote',
    firstSeenAt: daysAgo(3),
    lastSeenAt: hoursAgo(2),
    postedAt: daysAgo(4),
    applyUrl: 'https://jobs.ashbyhq.example/kestrel/123?src=careers',
    descriptionHtml: '<p>Build the ledger.</p><ul><li>Go</li></ul>',
  });
  ids.staff = await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Staff Engineer, Platform',
    techTags: ['Go', 'Kubernetes'],
    firstSeenAt: daysAgo(3),
  });
  ids.payments = await addJob(db, {
    companyId: northwind,
    sourceId: northwindSource,
    title: 'Backend Engineer, Payments',
    techTags: ['Go', 'PostgreSQL'],
    salaryMin: 2_800_000,
    salaryMax: 4_000_000,
    salaryCurrency: 'INR',
    salaryPeriod: 'year',
    firstSeenAt: daysAgo(3),
  });
  ids.data = await addJob(db, {
    companyId: northwind,
    sourceId: northwindSource,
    title: 'Data Engineer',
    techTags: ['Python'],
    firstSeenAt: daysAgo(3),
  });
  ids.designer = await addJob(db, {
    companyId: northwind,
    sourceId: northwindSource,
    title: 'Product Designer',
    techTags: ['Go'],
    category: 'design',
    firstSeenAt: daysAgo(3),
  });
  for (let i = 0; i < 2; i += 1) {
    await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      title: `Support Engineer ${i}`,
      category: 'support',
      firstSeenAt: daysAgo(3),
    });
  }
  for (let i = 0; i < 3; i += 1) {
    ids[`closed${i}`] = await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      title: `Closed Go Role ${i}`,
      techTags: ['Go', 'PostgreSQL', 'Kubernetes'],
      firstSeenAt: daysAgo(3),
      closedAt: hoursAgo(2),
    });
  }
  // One job added an hour ago, one that closed long ago, and a board duplicate of "senior".
  ids.fresh = await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Site Reliability Engineer',
    techTags: ['Kubernetes'],
    firstSeenAt: hoursAgo(1),
  });
  ids.ancient = await addJob(db, {
    companyId: kestrel,
    sourceId: kestrelSource,
    title: 'Old Role',
    firstSeenAt: daysAgo(120),
    closedAt: daysAgo(40),
  });
  ids.duplicate = await addJob(db, {
    companyId: kestrel,
    sourceId: board,
    title: 'Senior Backend Engineer',
    attribution: 'Remote OK',
    canonicalJobId: ids.senior.id,
    firstSeenAt: daysAgo(2),
  });

  await db.execute(sql`
    insert into fetch_runs (source_id, started_at, status, http_status, error) values
      (${northwindSource}, now() - interval '3 hours', 'error', 500, 'older failure'),
      (${northwindSource}, now() - interval '1 hour', 'error', 500, 'HTTP 500 from boards-api'),
      (${board}, now() - interval '2 hours', 'not_found', 404, null),
      (${kestrelSource}, now() - interval '2 hours', 'ok', 200, null)`);
});

afterAll(async () => {
  await t.destroy();
});

describe('job detail', () => {
  it('loads a job with real dates and everything the job page shows', async () => {
    const job = await getJobByPublicId(t.db, 'k3s7r9l2');
    expect(job).toMatchObject({
      publicId: 'k3s7r9l2',
      title: 'Senior Backend Engineer',
      companyName: 'Kestrel Labs',
      companySlug: 'kestrel-labs',
      ycBatch: 'W24',
      provider: 'ashby',
      sourceKind: 'ats',
      remoteScope: 'worldwide',
      salaryMin: 120_000,
      salaryMax: 160_000,
      salaryCurrency: 'USD',
      techTags: ['Go', 'PostgreSQL', 'Kubernetes'],
      canonicalJobId: null,
      closedAt: null,
      companyOptOut: false,
      saved: false,
      applyUrl: 'https://jobs.ashbyhq.example/kestrel/123?src=careers',
      descriptionHtml: '<p>Build the ledger.</p><ul><li>Go</li></ul>',
    });
    // Open, canonical roles at Kestrel: senior, staff and the SRE (not the old one or the duplicate).
    expect(job?.companyOpenRoles).toBe(3);
    expect(job?.lastSeenAt).toBeInstanceOf(Date);
    expect(job?.firstSeenAt).toBeInstanceOf(Date);
    expect(job?.postedAt).toBeInstanceOf(Date);
    expect(Date.now() - (job?.lastSeenAt.getTime() ?? 0)).toBeLessThan(3 * 3_600_000);
    expect(await getJobByPublicId(t.db, 'nope0000')).toBeNull();
  });

  it('builds the preview the graph panel shows', async () => {
    const job = await getOpenJob(t.db, 'k3s7r9l2');
    expect(job).not.toBeNull();
    expect(toJobPreview(job!)).toMatchObject({
      title: 'Senior Backend Engineer',
      companyName: 'Kestrel Labs',
      place: 'Remote',
      mode: 'Worldwide remote',
      salary: '$120k to $160k a year',
      salaryInr: 'About ₹100 to 133.3 LPA',
      level: 'Mid-senior level',
      checked: '2h ago',
      source: 'Kestrel Labs careers page (Ashby)',
      applyHref: '/out/k3s7r9l2',
      pageHref: '/job/kestrel-labs/senior-backend-engineer-k3s7r9l2',
    });
  });

  it('keeps closed jobs and duplicates out of preview panes', async () => {
    expect(await getOpenJob(t.db, ids.closed0!.publicId)).toBeNull();
    expect(await getOpenJob(t.db, ids.duplicate!.publicId)).toBeNull();
    const duplicate = await getJobByPublicId(t.db, ids.duplicate!.publicId);
    expect(duplicate?.canonicalJobId).toBe(ids.senior!.id);
    const closed = await getJobByPublicId(t.db, ids.closed0!.publicId);
    expect(closed?.closedAt).toBeInstanceOf(Date);
  });

  it('finds similar open roles: same category, most shared tech tags first', async () => {
    const job = (await getJobByPublicId(t.db, 'k3s7r9l2'))!;
    const similar = await getSimilarJobs(t.db, job);
    expect(similar).toHaveLength(3);
    // Staff shares Go + Kubernetes, Payments shares Go + PostgreSQL; then one-tag matches.
    expect(
      similar
        .slice(0, 2)
        .map((s) => s.title)
        .sort(),
    ).toEqual(['Backend Engineer, Payments', 'Staff Engineer, Platform']);
    expect(similar.slice(0, 2).every((s) => s.sharedTags === 2)).toBe(true);
    expect(similar[2]).toMatchObject({ title: 'Site Reliability Engineer', sharedTags: 1 });
    const titles = similar.map((s) => s.title);
    // Not itself, not closed roles (which share all three tags), not another category.
    expect(titles).not.toContain('Senior Backend Engineer');
    expect(titles.some((title) => title.startsWith('Closed'))).toBe(false);
    expect(titles).not.toContain('Product Designer');
  });

  it('lists the boards a canonical job is also on', async () => {
    expect(await getAlsoListedOn(t.db, ids.senior!.id)).toEqual(['Remote OK']);
    expect(await getAlsoListedOn(t.db, ids.staff!.id)).toEqual([]);
  });

  it('answers 410 only for jobs closed more than 30 days ago', async () => {
    expect(await isJobGone(t.db, ids.ancient!.publicId)).toBe(true);
    expect(await isJobGone(t.db, ids.closed0!.publicId)).toBe(false);
    expect(await isJobGone(t.db, 'k3s7r9l2')).toBe(false);
    expect(await isJobGone(t.db, 'nope0000')).toBe(false);
  });

  it('saves and unsaves a job', async () => {
    expect(await toggleSavedJob(t.db, 'k3s7r9l2')).toBe(true);
    expect((await getJobByPublicId(t.db, 'k3s7r9l2'))?.saved).toBe(true);
    expect(await toggleSavedJob(t.db, 'k3s7r9l2')).toBe(false);
    expect((await getJobByPublicId(t.db, 'k3s7r9l2'))?.saved).toBe(false);
    expect(await toggleSavedJob(t.db, 'nope0000')).toBeNull();
  });

  it('records an out click against the stored apply URL', async () => {
    const target = await getOutTarget(t.db, 'k3s7r9l2');
    expect(target).toMatchObject({
      id: ids.senior!.id,
      applyUrl: 'https://jobs.ashbyhq.example/kestrel/123?src=careers',
      optOut: false,
    });
    await recordOutClick(t.db, target!.id);
    await recordOutClick(t.db, target!.id);
    const clicks = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as "n" from out_clicks where job_id = ${target!.id}`,
    );
    expect(clicks[0]?.n).toBe(2);
    expect(await getOutTarget(t.db, 'nope0000')).toBeNull();
  });

  it('gives the list real dates too', async () => {
    const jobs = await findJobs(t.db, { company: 'kestrel-labs' });
    expect(jobs.map((j) => j.title).sort()).toEqual([
      'Senior Backend Engineer',
      'Site Reliability Engineer',
      'Staff Engineer, Platform',
    ]);
    expect(jobs.every((j) => j.lastSeenAt instanceof Date && j.firstSeenAt instanceof Date)).toBe(
      true,
    );
  });
});

describe('companies', () => {
  it('lists companies with open-role counts, by name and by YC', async () => {
    const all = await listCompanies(t.db, {});
    expect(all.map((c) => [c.slug, c.openRoles])).toEqual([
      ['northwind-health', 5],
      ['kestrel-labs', 3],
    ]);
    expect(await countCompanies(t.db, {})).toBe(2);
    expect((await listCompanies(t.db, { q: 'kest' })).map((c) => c.slug)).toEqual(['kestrel-labs']);
    expect((await listCompanies(t.db, { yc: true })).map((c) => c.slug)).toEqual(['kestrel-labs']);
    expect(await countCompanies(t.db, { q: '100%' })).toBe(0);
  });

  it('builds the company page: trend over 13 weeks and the tech stack', async () => {
    const company = await getCompanyBySlug(t.db, 'kestrel-labs');
    expect(company).toMatchObject({ name: 'Kestrel Labs', ycBatch: 'W24', openRoles: 3 });
    const trend = await getHiringTrend(t.db, kestrel);
    expect(trend).toHaveLength(13);
    expect(trend.every((week) => /^\d{4}-\d{2}-\d{2}$/.test(week.weekStart))).toBe(true);
    // Senior, staff and the SRE; the 120-day-old role is outside the window, the duplicate hidden.
    expect(trend.reduce((n, week) => n + week.jobs, 0)).toBe(3);
    expect(await getTechStack(t.db, kestrel)).toEqual([
      { tag: 'Kubernetes', jobs: 3 },
      { tag: 'Go', jobs: 2 },
      { tag: 'PostgreSQL', jobs: 1 },
    ]);
    expect(await getCompanyBySlug(t.db, 'missing')).toBeNull();
  });

  it('counts categories and active providers for the filters', async () => {
    const categories = await getCategoryCounts(t.db);
    expect(Object.fromEntries(categories.map((c) => [c.category, c.jobs]))).toEqual({
      engineering: 5,
      support: 2,
      design: 1,
    });
    expect(await getActiveProviders(t.db)).toEqual(['ashby', 'greenhouse', 'remoteok']);
  });
});

describe('health', () => {
  it('counts sources by status', async () => {
    expect(await getSourcesByStatus(t.db)).toEqual([
      { status: 'active', sources: 2 },
      { status: 'failing', sources: 1 },
    ]);
  });

  it('derives open jobs now and a day ago, and raises the alarm on a 20% drop', async () => {
    const totals = await getHealthTotals(t.db);
    // Open now: 7 of the three-day-old jobs plus the new SRE. A day ago: all ten.
    expect(totals.openJobs).toBe(8);
    expect(totals.openJobsYesterday).toBe(10);
    expect(totals.totalJobs).toBe(13);
    expect(totals.companies).toBe(2);
    expect(totals.sources).toBe(3);
    expect(totals.runsLastDay).toBe(4);
    expect(totals.failedRunsLastDay).toBe(3);
    expect(totals.lastRunAt).toBeInstanceOf(Date);
    const drop = openJobsDrop(totals.openJobs, totals.openJobsYesterday);
    expect(drop.alarm).toBe(true);
    expect(drop.fraction).toBeCloseTo(0.2);
  });

  it('counts jobs added and closed per day over 14 days', async () => {
    const days = await getDailyJobCounts(t.db, 14);
    expect(days).toHaveLength(14);
    expect(days.map((d) => d.day)).toEqual([...days.map((d) => d.day)].sort());
    // Ten three days ago plus the new one; the 120-day-old job and the duplicate do not count.
    expect(days.reduce((n, d) => n + d.added, 0)).toBe(11);
    expect(days.reduce((n, d) => n + d.closed, 0)).toBe(3);
    expect(Math.max(...days.map((d) => d.added))).toBeGreaterThanOrEqual(10);
  });

  it('lists failing sources, longest-failing first, with the latest error', async () => {
    const failing = await getFailingSources(t.db);
    expect(failing.map((s) => [s.provider, s.consecutiveFailures])).toEqual([
      ['greenhouse', 5],
      ['remoteok', 2],
    ]);
    expect(failing[0]).toMatchObject({
      slug: 'northwind',
      status: 'failing',
      companyName: 'Northwind Health',
      lastError: 'HTTP 500 from boards-api',
    });
    expect(failing[0]?.lastSuccessAt).toBeInstanceOf(Date);
    // No error text on the run: the HTTP status stands in.
    expect(failing[1]).toMatchObject({ companyName: null, lastError: 'HTTP 404' });
  });
});

describe('approval queue', () => {
  let appId = 0;
  let waitingId = 0;

  beforeAll(async () => {
    const rows = await t.db.execute<{ id: number }>(sql`
      insert into applications (job_id, score, status, email_subject, email_body, gmail_draft_id,
        email_approved, score_reasons)
      values (${ids.senior!.id}, 91, 'approved', 'Backend role at Kestrel', 'Hello there.',
        'draft-123', true, ${JSON.stringify({ reasons: ['Go matches'], missing: ['Kafka'] })}::jsonb)
      returning id::int as "id"`);
    appId = rows[0]!.id;
    const waiting = await t.db.execute<{ id: number }>(sql`
      insert into applications (job_id, score, status, needs_input_question)
      values (${ids.staff!.id}, 75, 'needs_input',
        'Are you authorised to work in India? [options: Yes | No] (+2 more questions waiting)')
      returning id::int as "id"`);
    waitingId = waiting[0]!.id;
    await t.db.execute(sql`
      insert into applications (job_id, score, status, sent_at, replied_at) values
        (${ids.payments!.id}, 80, 'replied', '2026-11-24T10:00:00Z', '2026-11-25T10:00:00Z'),
        (${ids.data!.id}, 72, 'emailed', '2026-11-26T10:00:00Z', null),
        (${ids.designer!.id}, 70, 'emailed', '2026-11-17T10:00:00Z', null)`);
    await t.db.execute(sql`
      insert into suppression (email, reason) values
        ('bounced@northwind.example', 'bounce'), ('stop@northwind.example', 'asked to stop')`);
  });

  it('shows queued, needs-input and approved applications, highest score first', async () => {
    const queue = await getQueue(t.db);
    expect(queue.map((item) => [item.id, item.status, item.score])).toEqual([
      [appId, 'approved', 91],
      [waitingId, 'needs_input', 75],
    ]);
    expect(queue[0]).toMatchObject({
      emailSubject: 'Backend role at Kestrel',
      emailApproved: true,
      hasScreenshot: false,
      contact: null,
      job: { publicId: 'k3s7r9l2', title: 'Senior Backend Engineer', companyName: 'Kestrel Labs' },
    });
    expect(scoreReasonLines(queue[0]?.scoreReasons)).toEqual({
      reasons: ['Go matches'],
      missing: ['Kafka'],
    });
    // The question is kept exactly as the agent stored it.
    expect(queue[1]?.needsInputQuestion).toBe(
      'Are you authorised to work in India? [options: Yes | No] (+2 more questions waiting)',
    );
    expect(await getWaitingQuestion(t.db, waitingId)).toEqual({
      status: 'needs_input',
      question:
        'Are you authorised to work in India? [options: Yes | No] (+2 more questions waiting)',
    });
  });

  it('editing a draft withdraws the approval and drops the stored Gmail draft', async () => {
    expect(await saveDraft(t.db, appId, 'New subject', 'New body.')).toBe(true);
    const rows = await t.db.execute(sql`
      select email_subject, email_body, email_approved, gmail_draft_id, status
      from applications where id = ${appId}`);
    expect(rows[0]).toEqual({
      email_subject: 'New subject',
      email_body: 'New body.',
      email_approved: false,
      gmail_draft_id: null,
      status: 'queued',
    });
  });

  it('will not approve an email that has no contact', async () => {
    expect(await approveEmail(t.db, appId)).toBe(false);
    const rows = await t.db.execute(
      sql`select email_approved, status from applications where id = ${appId}`,
    );
    expect(rows[0]).toEqual({ email_approved: false, status: 'queued' });
  });

  it('stores a hand-pasted contact as manual and verified, and refuses suppressed addresses', async () => {
    expect(
      await setManualContact(t.db, appId, {
        name: null,
        role: null,
        email: 'Bounced@Northwind.example',
      }),
    ).toBe('suppressed');
    expect(
      await setManualContact(t.db, 999_999, { name: null, role: null, email: 'a@b.example' }),
    ).toBe('not_found');
    expect(
      await setManualContact(t.db, appId, {
        name: 'Priya N',
        role: 'CTO',
        email: ' Priya@Kestrel.example ',
      }),
    ).toBe('ok');
    const contacts = await t.db.execute(sql`
      select c.email, c.name, c.source, c.verified, c.company_id::int as company_id
      from applications a join contacts c on c.id = a.contact_id where a.id = ${appId}`);
    expect(contacts[0]).toEqual({
      email: 'priya@kestrel.example',
      name: 'Priya N',
      source: 'manual',
      verified: true,
      company_id: kestrel,
    });
    // Pasting the same address again updates the one row.
    expect(
      await setManualContact(t.db, appId, {
        name: null,
        role: null,
        email: 'priya@kestrel.example',
      }),
    ).toBe('ok');
    const count = await t.db.execute<{ n: number }>(sql`select count(*)::int as "n" from contacts`);
    expect(count[0]?.n).toBe(1);
    const queue = await getQueue(t.db);
    expect(queue[0]?.contact).toMatchObject({
      email: 'priya@kestrel.example',
      name: 'Priya N',
      source: 'manual',
    });
  });

  it('approves the email once there is a draft and a contact', async () => {
    expect(await approveEmail(t.db, appId)).toBe(true);
    const rows = await t.db.execute(
      sql`select email_approved, status from applications where id = ${appId}`,
    );
    expect(rows[0]).toEqual({ email_approved: true, status: 'approved' });
    // An application waiting on a question cannot be approved.
    expect(await approveEmail(t.db, waitingId)).toBe(false);
  });

  it('approves a form only when there is a screenshot to have looked at', async () => {
    expect(await approveForm(t.db, appId)).toBe(false);
    await t.db.execute(sql`
      update applications set form_screenshot_path = './data/screenshots/application-1.png'
      where id = ${appId}`);
    expect(await approveForm(t.db, appId)).toBe(true);
    const rows = await t.db.execute(
      sql`select form_approved from applications where id = ${appId}`,
    );
    expect(rows[0]).toEqual({ form_approved: true });
  });

  it('reports the pipeline: counts, weekly reply rate and bounces', async () => {
    expect(await getStatusCounts(t.db)).toEqual({
      approved: 1,
      needs_input: 1,
      replied: 1,
      emailed: 2,
    });
    expect(await getWeeklyReplyRate(t.db)).toEqual([
      { week: '2026-W48', emailed: 2, replied: 1 },
      { week: '2026-W47', emailed: 1, replied: 0 },
    ]);
    expect(await getSuppressionCounts(t.db)).toEqual({ total: 2, bounces: 1 });
    const pipeline = await getPipeline(t.db);
    expect(pipeline).toHaveLength(5);
    const replied = pipeline.find((row) => row.status === 'replied');
    expect(replied?.sentAt?.toISOString()).toBe('2026-11-24T10:00:00.000Z');
    expect(replied?.repliedAt).toBeInstanceOf(Date);
  });

  it('moves an application along, and skips one', async () => {
    const replied = (await getPipeline(t.db)).find((row) => row.status === 'replied')!;
    expect(await moveApplication(t.db, replied.id, 'interview')).toBe(true);
    expect((await getStatusCounts(t.db)).interview).toBe(1);
    expect(await moveApplication(t.db, 999_999, 'rejected')).toBe(false);
    expect(await skipApplication(t.db, waitingId)).toBe(true);
    expect((await getQueue(t.db)).map((item) => item.id)).toEqual([appId]);
    // Already out of the queue: skipping again changes nothing.
    expect(await skipApplication(t.db, waitingId)).toBe(false);
  });
});

describe('saved searches and add-company', () => {
  it('stores a search as the filter params the /jobs URL carries', async () => {
    const id = await createSavedSearch(t.db, 'Remote Go', { q: 'go', remote: 'remote' });
    let searches = await listSavedSearches(t.db);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({
      id,
      name: 'Remote Go',
      query: { q: 'go', remote: 'remote' },
      channel: 'email',
      lastRunAt: null,
    });
    expect(searches[0]?.createdAt).toBeInstanceOf(Date);
    await setSavedSearchChannel(t.db, id, 'none');
    searches = await listSavedSearches(t.db);
    expect(searches[0]?.channel).toBe('none');
    await deleteSavedSearch(t.db, id);
    expect(await listSavedSearches(t.db)).toEqual([]);
  });

  it('adds a company with its ATS source once, and reuses both the second time', async () => {
    const input = {
      companyName: 'Tallybird',
      website: 'https://www.tallybird.example/',
      domain: 'tallybird.example',
      kind: 'ats' as const,
      provider: 'workable',
      slug: 'tallybird',
      url: null,
    };
    const first = await addCompanyWithSource(t.db, input);
    expect(first).toMatchObject({ companySlug: 'tallybird', sourceCreated: true });
    const second = await addCompanyWithSource(t.db, input);
    expect(second).toEqual({ ...first, sourceCreated: false });
    const rows = await t.db.execute(sql`
      select c.name, c.domain, s.kind, s.provider, s.slug, s.url, s.status
      from sources s join companies c on c.id = s.company_id where s.id = ${first.sourceId}`);
    expect(rows[0]).toEqual({
      name: 'Tallybird',
      domain: 'tallybird.example',
      kind: 'ats',
      provider: 'workable',
      slug: 'tallybird',
      url: null,
      status: 'active',
    });
  });

  it('gives a second company with the same name its own slug, and stores custom pages by URL', async () => {
    const custom = await addCompanyWithSource(t.db, {
      companyName: 'Tallybird',
      website: 'https://tallybird.io/',
      domain: 'tallybird.io',
      kind: 'custom',
      provider: 'custom',
      slug: null,
      url: 'https://tallybird.io/careers',
    });
    expect(custom).toMatchObject({ companySlug: 'tallybird-2', sourceCreated: true });
    const rows = await t.db.execute(sql`
      select kind, provider, slug, url from sources where id = ${custom.sourceId}`);
    expect(rows[0]).toEqual({
      kind: 'custom',
      provider: 'custom',
      slug: null,
      url: 'https://tallybird.io/careers',
    });
  });

  it('records submissions as pending or accepted', async () => {
    const id = await recordSubmission(t.db, {
      name: 'Paperplane',
      website: 'https://paperplane.example/',
      status: 'pending',
      note: 'no supported ATS found',
    });
    const rows = await t.db.execute(sql`
      select name, website, status, provider, slug, note from company_submissions where id = ${id}`);
    expect(rows[0]).toEqual({
      name: 'Paperplane',
      website: 'https://paperplane.example/',
      status: 'pending',
      provider: null,
      slug: null,
      note: 'no supported ATS found',
    });
  });
});
