-- Phase 10-13: the personal apply agent ("Personal apply agent" in docs/GUIDE.md).
create table profile (
  id          int primary key default 1 check (id = 1),
  data        jsonb not null,                -- { profile, targets, sampleEmails }
  resume_path text not null,
  updated_at  timestamptz not null default now()
);

create table contacts (
  id bigint generated always as identity primary key,
  company_id bigint not null references companies(id),
  name text, role text, email text not null,
  source text not null check (source in ('posting','hiring_manager','company_page','pattern_verified','manual')),
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (company_id, email)
);

create table applications (
  id bigint generated always as identity primary key,
  job_id bigint not null unique references jobs(id),
  score int not null,
  status text not null default 'queued'
    check (status in ('queued','needs_input','approved','emailed','form_submitted','replied','interview','rejected','skipped')),
  contact_id bigint references contacts(id),
  email_subject text, email_body text, gmail_thread_id text,
  form_answers jsonb, form_screenshot_path text,
  sent_at timestamptz, followup_sent_at timestamptz, replied_at timestamptz,
  created_at timestamptz not null default now(),
  -- Bookkeeping beyond the guide's columns:
  score_reasons jsonb,                            -- reasons + missing requirements from the scoring call
  gmail_draft_id text,
  email_approved boolean not null default false,  -- send_draft refuses unless true
  form_approved boolean not null default false,   -- the form is submitted only when true
  needs_input_question text,                      -- what the agent is waiting on you for
  facts_used jsonb,                               -- which profile facts the draft used
  updated_at timestamptz not null default now()
);
create index applications_status on applications (status);

create table suppression (email text primary key, reason text not null, added_at timestamptz not null default now());

-- Every outbound email, so the daily cap and spacing rules are enforced from data, not memory.
create table email_sends (
  id bigint generated always as identity primary key,
  application_id bigint not null references applications(id),
  to_email text not null,
  kind text not null check (kind in ('first','followup')),
  gmail_message_id text,
  sent_at timestamptz not null default now()
);
create index email_sends_sent_at on email_sends (sent_at);
