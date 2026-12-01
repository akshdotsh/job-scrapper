// Typed mirror of migrations/*.sql. The SQL files are the source of truth for the database;
// this file exists so queries are typed. A test (schema.test.ts) checks the two agree.
import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
/** PostGIS geography(Point,4326). Read and written through SQL helpers, never as a JS value. */
const geographyPoint = customType<{ data: string }>({ dataType: () => 'geography(Point,4326)' });

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const REMOTE_SCOPES = [
  'worldwide',
  'region',
  'country',
  'hybrid',
  'onsite',
  'unknown',
] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

export const SOURCE_KINDS = ['ats', 'board', 'custom'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_STATUSES = ['active', 'failing', 'dead'] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const FETCH_STATUSES = ['ok', 'not_found', 'error'] as const;
export type FetchStatus = (typeof FETCH_STATUSES)[number];

export const SENIORITIES = ['intern', 'junior', 'mid', 'senior', 'lead'] as const;
export type Seniority = (typeof SENIORITIES)[number];

export const APPLICATION_STATUSES = [
  'queued',
  'needs_input',
  'approved',
  'emailed',
  'form_submitted',
  'replied',
  'interview',
  'rejected',
  'skipped',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const CONTACT_SOURCES = [
  'posting',
  'hiring_manager',
  'company_page',
  'pattern_verified',
  'manual',
] as const;
export type ContactSource = (typeof CONTACT_SOURCES)[number];

export const companies = pgTable('companies', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  domain: text('domain').unique(),
  logoUrl: text('logo_url'),
  ycBatch: text('yc_batch'),
  createdAt: ts('created_at').notNull().defaultNow(),
  website: text('website'),
  description: text('description'),
  optOut: boolean('opt_out').notNull().default(false),
  redetectAt: ts('redetect_at'),
  detectCheckedAt: ts('detect_checked_at'),
  hiringHint: boolean('hiring_hint').notNull().default(false),
});

export const sources = pgTable('sources', {
  id: id(),
  companyId: bigint('company_id', { mode: 'number' }).references(() => companies.id),
  kind: text('kind', { enum: SOURCE_KINDS }).notNull(),
  provider: text('provider').notNull(),
  slug: text('slug'),
  url: text('url'),
  status: text('status', { enum: SOURCE_STATUSES }).notNull().default('active'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  lastSuccessAt: ts('last_success_at'),
  nextFetchAt: ts('next_fetch_at').notNull().defaultNow(),
  emptyRuns: integer('empty_runs').notNull().default(0),
  first404At: ts('first_404_at'),
  lastChangedAt: ts('last_changed_at'),
  deadReason: text('dead_reason'),
  etag: text('etag'),
  lastModified: text('last_modified'),
  attribution: text('attribution'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const jobs = pgTable('jobs', {
  id: id(),
  publicId: text('public_id').notNull().unique(),
  companyId: bigint('company_id', { mode: 'number' })
    .notNull()
    .references(() => companies.id),
  sourceId: bigint('source_id', { mode: 'number' })
    .notNull()
    .references(() => sources.id),
  sourceJobId: text('source_job_id').notNull(),
  title: text('title').notNull(),
  descriptionHtml: text('description_html').notNull(),
  descriptionText: text('description_text').notNull(),
  locationText: text('location_text'),
  countries: text('countries').array().notNull().default([]),
  remoteScope: text('remote_scope', { enum: REMOTE_SCOPES }).notNull().default('unknown'),
  category: text('category'),
  seniority: text('seniority'),
  employmentType: text('employment_type'),
  salaryMin: numeric('salary_min', { mode: 'number' }),
  salaryMax: numeric('salary_max', { mode: 'number' }),
  salaryCurrency: text('salary_currency'),
  salaryPeriod: text('salary_period'),
  applyUrl: text('apply_url').notNull(),
  attribution: text('attribution'),
  contentHash: text('content_hash').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  canonicalJobId: bigint('canonical_job_id', { mode: 'number' }),
  postedAt: ts('posted_at'),
  firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  closedAt: ts('closed_at'),
  search: tsvector('search').generatedAlwaysAs(''), // real expression lives in 0001_core.sql
  department: text('department'),
  techTags: text('tech_tags').array().notNull().default([]),
  visaSponsorship: boolean('visa_sponsorship'),
  countryLimit: text('country_limit').array().notNull().default([]),
  limitEvidence: text('limit_evidence'),
  salaryText: text('salary_text'),
  minYears: integer('min_years'),
  maxYears: integer('max_years'),
});

export const fetchRuns = pgTable('fetch_runs', {
  id: id(),
  sourceId: bigint('source_id', { mode: 'number' })
    .notNull()
    .references(() => sources.id),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
  status: text('status', { enum: FETCH_STATUSES }).notNull(),
  httpStatus: integer('http_status'),
  jobsFound: integer('jobs_found'),
  jobsNew: integer('jobs_new'),
  jobsChanged: integer('jobs_changed'),
  jobsClosed: integer('jobs_closed'),
  error: text('error'),
});

export const cities = pgTable('cities', {
  id: bigint('id', { mode: 'number' }).primaryKey(),
  name: text('name').notNull(),
  asciiName: text('ascii_name').notNull(),
  altNames: text('alt_names').array().notNull().default([]),
  country: text('country').notNull(),
  admin1: text('admin1'),
  population: bigint('population', { mode: 'number' }).notNull().default(0),
  point: geographyPoint('point').notNull(),
});

export const jobLocations = pgTable('job_locations', {
  id: id(),
  jobId: bigint('job_id', { mode: 'number' })
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  city: text('city'),
  country: text('country'),
  point: geographyPoint('point'),
});

export const geocodeCache = pgTable('geocode_cache', {
  key: text('key').primaryKey(),
  cityId: bigint('city_id', { mode: 'number' }).references(() => cities.id),
  city: text('city'),
  country: text('country'),
});

export const llmCache = pgTable(
  'llm_cache',
  {
    kind: text('kind').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.key] })],
);

export const savedSearches = pgTable('saved_searches', {
  id: id(),
  name: text('name').notNull(),
  query: jsonb('query').$type<Record<string, string>>().notNull(),
  channel: text('channel', { enum: ['email', 'none'] })
    .notNull()
    .default('email'),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastRunAt: ts('last_run_at'),
});

export const alertsSent = pgTable('alerts_sent', {
  id: id(),
  savedSearchId: bigint('saved_search_id', { mode: 'number' })
    .notNull()
    .references(() => savedSearches.id, { onDelete: 'cascade' }),
  jobId: bigint('job_id', { mode: 'number' })
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  sentAt: ts('sent_at').notNull().defaultNow(),
});

export const companySubmissions = pgTable('company_submissions', {
  id: id(),
  name: text('name').notNull(),
  website: text('website').notNull(),
  status: text('status', { enum: ['pending', 'accepted', 'rejected'] })
    .notNull()
    .default('pending'),
  provider: text('provider'),
  slug: text('slug'),
  note: text('note'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const outClicks = pgTable('out_clicks', {
  id: id(),
  jobId: bigint('job_id', { mode: 'number' })
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  clickedAt: ts('clicked_at').notNull().defaultNow(),
});

export const savedJobs = pgTable('saved_jobs', {
  jobId: bigint('job_id', { mode: 'number' })
    .primaryKey()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  savedAt: ts('saved_at').notNull().defaultNow(),
});

export const profile = pgTable('profile', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').notNull(),
  resumePath: text('resume_path').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const contacts = pgTable('contacts', {
  id: id(),
  companyId: bigint('company_id', { mode: 'number' })
    .notNull()
    .references(() => companies.id),
  name: text('name'),
  role: text('role'),
  email: text('email').notNull(),
  source: text('source', { enum: CONTACT_SOURCES }).notNull(),
  verified: boolean('verified').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const applications = pgTable('applications', {
  id: id(),
  jobId: bigint('job_id', { mode: 'number' })
    .notNull()
    .unique()
    .references(() => jobs.id),
  score: integer('score').notNull(),
  status: text('status', { enum: APPLICATION_STATUSES }).notNull().default('queued'),
  contactId: bigint('contact_id', { mode: 'number' }).references(() => contacts.id),
  emailSubject: text('email_subject'),
  emailBody: text('email_body'),
  gmailThreadId: text('gmail_thread_id'),
  formAnswers: jsonb('form_answers'),
  formScreenshotPath: text('form_screenshot_path'),
  sentAt: ts('sent_at'),
  followupSentAt: ts('followup_sent_at'),
  repliedAt: ts('replied_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  scoreReasons: jsonb('score_reasons'),
  gmailDraftId: text('gmail_draft_id'),
  emailApproved: boolean('email_approved').notNull().default(false),
  formApproved: boolean('form_approved').notNull().default(false),
  needsInputQuestion: text('needs_input_question'),
  factsUsed: jsonb('facts_used'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const suppression = pgTable('suppression', {
  email: text('email').primaryKey(),
  reason: text('reason').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
});

export const emailSends = pgTable('email_sends', {
  id: id(),
  applicationId: bigint('application_id', { mode: 'number' })
    .notNull()
    .references(() => applications.id),
  toEmail: text('to_email').notNull(),
  kind: text('kind', { enum: ['first', 'followup'] }).notNull(),
  gmailMessageId: text('gmail_message_id'),
  sentAt: ts('sent_at').notNull().defaultNow(),
});

export type Company = typeof companies.$inferSelect;
export type NewCompany = typeof companies.$inferInsert;
export type Source = typeof sources.$inferSelect;
export type NewSource = typeof sources.$inferInsert;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type FetchRun = typeof fetchRuns.$inferSelect;
export type City = typeof cities.$inferSelect;
export type JobLocation = typeof jobLocations.$inferSelect;
export type SavedSearch = typeof savedSearches.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Application = typeof applications.$inferSelect;
export type Profile = typeof profile.$inferSelect;
