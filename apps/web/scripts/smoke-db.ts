// Scratch database for smoke-testing the built site by hand.
//   corepack pnpm exec tsx apps/web/scripts/smoke-db.ts create   -> prints DATABASE_URL and ids
//   corepack pnpm exec tsx apps/web/scripts/smoke-db.ts drop
// Uses the local Postgres from docker-compose (or TEST_DATABASE_URL). Never point it at real data.
import { sql } from 'drizzle-orm';
import { connect, migrate } from '@branchroles/db';
import {
  BENGALURU,
  addCity,
  addCompany,
  addJob,
  addSource,
  daysAgo,
  hoursAgo,
  northOfBengaluru,
} from '../test/helpers';

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const NAME = 'branchroles_smoke';

function scratchUrl(): string {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${NAME}`;
  return url.toString();
}

async function admin(statement: string): Promise<void> {
  const handle = connect(ADMIN_URL, { max: 1 });
  try {
    await handle.sql.unsafe(statement);
  } finally {
    await handle.close();
  }
}

async function drop(): Promise<void> {
  await admin(`drop database if exists ${NAME} with (force)`);
}

async function create(): Promise<void> {
  await drop();
  await admin(`create database ${NAME}`);
  const url = scratchUrl();
  await migrate(url);
  const handle = connect(url, { max: 2 });
  const { db } = handle;
  try {
    await addCity(db, BENGALURU);
    const kestrel = await addCompany(db, {
      name: 'Kestrel Labs',
      slug: 'kestrel-labs',
      ycBatch: 'W24',
    });
    const kestrelSource = await addSource(db, {
      companyId: kestrel,
      provider: 'ashby',
      slug: 'kestrel',
      lastSuccessAt: hoursAgo(2),
    });
    const northwind = await addCompany(db, { name: 'Northwind Health', slug: 'northwind-health' });
    const northwindSource = await addSource(db, {
      companyId: northwind,
      slug: 'northwind',
      status: 'failing',
      consecutiveFailures: 3,
      lastSuccessAt: daysAgo(2),
    });
    await db.execute(sql`
      insert into fetch_runs (source_id, started_at, status, http_status, error) values
        (${northwindSource}, now() - interval '1 hour', 'error', 500, 'HTTP 500 from the feed'),
        (${kestrelSource}, now() - interval '2 hours', 'ok', 200, null)`);

    const senior = await addJob(db, {
      companyId: kestrel,
      sourceId: kestrelSource,
      publicId: 'k3s7r9l2',
      title: 'Senior Backend Engineer',
      techTags: ['Go', 'PostgreSQL', 'Kubernetes'],
      seniority: 'senior',
      remoteScope: 'worldwide',
      salaryMin: 120_000,
      salaryMax: 160_000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      locationText: 'Remote',
      postedAt: daysAgo(1),
      firstSeenAt: daysAgo(1),
      lastSeenAt: hoursAgo(3),
      applyUrl: 'https://jobs.ashbyhq.example/kestrel/123?src=careers',
      descriptionHtml:
        '<p>Build the ledger that moves money for clinics.</p><h3>What you will do</h3><ul><li>Design Go services</li><li>Own PostgreSQL schemas</li></ul>',
    });
    await addJob(db, {
      companyId: kestrel,
      sourceId: kestrelSource,
      title: 'Staff Engineer, Platform',
      techTags: ['Go', 'Kubernetes'],
      remoteScope: 'hybrid',
      countries: ['IN'],
      salaryMin: 7_000_000,
      salaryMax: 9_500_000,
      salaryCurrency: 'INR',
      salaryPeriod: 'year',
      locationText: 'Indiranagar, Bengaluru',
      location: northOfBengaluru(7),
      firstSeenAt: daysAgo(70),
      lastSeenAt: hoursAgo(2),
    });
    const payments = await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      title: 'Backend Engineer, Payments',
      techTags: ['Go', 'PostgreSQL'],
      remoteScope: 'hybrid',
      countries: ['IN'],
      salaryMin: 2_800_000,
      salaryMax: 4_000_000,
      salaryCurrency: 'INR',
      salaryPeriod: 'year',
      locationText: 'Koramangala, Bengaluru',
      location: northOfBengaluru(4),
      firstSeenAt: daysAgo(2),
      lastSeenAt: hoursAgo(3),
    });
    await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      title: 'Data Engineer',
      techTags: ['Python'],
      remoteScope: 'onsite',
      countries: ['IN'],
      locationText: 'Hebbal, Bengaluru',
      location: northOfBengaluru(12),
    });
    const recentlyClosed = await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      publicId: 'cl0sed05',
      title: 'Platform Engineer',
      techTags: ['Go'],
      firstSeenAt: daysAgo(30),
      closedAt: daysAgo(5),
    });
    const longClosed = await addJob(db, {
      companyId: northwind,
      sourceId: northwindSource,
      publicId: 'cl0sed40',
      title: 'Site Reliability Engineer',
      firstSeenAt: daysAgo(120),
      closedAt: daysAgo(40),
    });

    await db.execute(sql`
      insert into applications (job_id, score, status, email_subject, email_body)
      values (${payments.id}, 88, 'queued', 'Backend role at Northwind', 'Hello, I saw the payments role.')`);
    await db.execute(sql`
      insert into applications (job_id, score, status, needs_input_question, gmail_draft_id)
      values (${senior.id}, 74, 'needs_input',
        'Are you authorised to work in India? [options: Yes | No] (+1 more question waiting)', null)`);

    console.log(
      JSON.stringify(
        {
          DATABASE_URL: url,
          open: senior.publicId,
          recentlyClosed: recentlyClosed.publicId,
          longClosed: longClosed.publicId,
        },
        null,
        2,
      ),
    );
  } finally {
    await handle.close();
  }
}

const command = process.argv[2];
if (command === 'create') await create();
else if (command === 'drop') await drop();
else {
  console.error('Usage: smoke-db.ts create | drop');
  process.exitCode = 1;
}
