# Job Aggregator Build Guide (RemJobs-style)

2026-11-30

This guide builds a job board that pulls openings from companies' own careers pages, refreshes them twice a day, and serves them on a searchable site. Hand it to Claude Code phase by phase using the prompts in the build plan.

## Architecture (HLD)

_(Diagram: system architecture · 11 parts. See the original guide doc.)_

Sources are fetched by workers on a schedule, cleaned by the normaliser and written to Postgres. The website and the alerts worker only ever read from Postgres and the search index, so a broken scraper can never take the site down.

## Tech stack

Use TypeScript for everything, so Claude Code works in one language across fetchers, database and website.

| Part | Use | Why |
| --- | --- | --- |
| Language | TypeScript on Node 22 | One language for workers and site |
| Repo | pnpm monorepo: `apps/web`, `apps/worker`, `packages/db`, `packages/adapters` | Shared types between worker and site |
| Database | Postgres on Neon or Supabase | Free tier, built-in full-text search |
| ORM | Drizzle | Typed schema and plain SQL migrations |
| Validation | Zod | Feeds change shape; fail loudly, not silently |
| HTTP | Built-in `fetch` plus `p-limit` and `p-retry` | Concurrency caps and backoff without a framework |
| HTML parsing | Cheerio | Reading JSON-LD and links from careers pages |
| Headless browser | Playwright, only for pages that need JavaScript | Slow and costly, so last resort |
| Scheduler | GitHub Actions cron to start; a queue (BullMQ or pg-boss) later | Free, no server to run |
| Website | Next.js App Router on Vercel | Server-rendered job pages for SEO |
| Search | Postgres full-text first; Meilisearch past roughly 300k jobs | Avoid a second system until needed |
| Email alerts | Resend | Simple API, free tier |
| Tests | Vitest with saved feed fixtures | Adapters are tested offline |

## Data sources: public ATS feeds

Most companies host their careers page on an applicant tracking system (ATS), and seven of them expose a public job feed that needs only the company's slug. This is the main source; HTML scraping is the fallback.

| Platform | Feed (GET, no login) | Format | Watch out for |
| --- | --- | --- | --- |
| [Greenhouse](https://developers.greenhouse.io/job-board.html) | `https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | JSON | One call returns every job with its description. Token is the path in `boards.greenhouse.io/{token}` or `job-boards.greenhouse.io/{token}`. |
| [Lever](https://github.com/lever/postings-api) | `https://api.lever.co/v0/postings/{site}?mode=json` | JSON | EU accounts answer on `api.eu.lever.co`; try it when the global host returns 404. Slugs are case-sensitive. |
| [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) | `https://api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true` | JSON | Skip jobs where `isListed` is false. Salary comes structured. |
| [Workable](https://workable.readme.io/docs/jobs-1) | `https://apply.workable.com/api/v1/widget/accounts/{slug}?details=true` | JSON | `www.workable.com/api/accounts/{slug}` redirects to the same data. |
| [SmartRecruiters](https://developers.smartrecruiters.com/docs/endpoints) | `https://api.smartrecruiters.com/v1/companies/{id}/postings?limit=100&offset=0` | JSON | Paginated. The list has summaries only; fetch `/postings/{postingId}` for the description. |
| [Recruitee](https://docs.recruitee.com/reference/authentication-1) | `https://{company}.recruitee.com/api/offers/` | JSON | Recruitee's docs say calls without a company token will return 401 after 10 February 2027. Treat this adapter as temporary. |
| [Personio](https://developer.personio.de/reference/get_xml) | `https://{company}.jobs.personio.de/xml?language=en` | XML | No salary field. Default language is German without the parameter. |

Build order: Greenhouse, Lever, Ashby first. Add Workable and SmartRecruiters next, then Personio and Recruitee for European coverage.

Each adapter exposes the same two functions, so the rest of the system never knows which ATS it is talking to:

```ts
interface AtsAdapter {
  ats: 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'smartrecruiters' | 'recruitee' | 'personio';
  // Returns null when the slug does not exist (404), throws on any other failure.
  fetchJobs(slug: string): Promise<RawJob[] | null>;
  // Turns a careers-page URL or HTML into a slug, or null when it is not this ATS.
  detect(urlOrHtml: string): string | null;
}

interface RawJob {
  sourceId: string;        // the ATS's own job id
  title: string;
  descriptionHtml: string;
  locationText: string;    // as written by the company
  remoteHint: boolean | null;
  department: string | null;
  employmentType: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  applyUrl: string;        // the company's own posting
  postedAt: string | null; // ISO date
}
```

## More sources: enterprise ATS, job boards, YC and LinkedIn

Add these after the first seven adapters work. Every source plugs into the same `sources` table, so adding one is a new adapter file and nothing else.

### Second-wave ATS platforms

These serve published jobs without login, but mostly through endpoints the vendor does not document for outside use. Open a careers page on each, watch the network tab, and save a fixture before writing the adapter.

| Platform | Where the jobs are | Notes |
| --- | --- | --- |
| Workday | `POST https://{tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs` with body `{"appliedFacets":{},"limit":20,"offset":0,"searchText":""}` | Biggest enterprise source. A GET returns 400. Paginated 20 at a time; description needs a second call per job. You need the full board URL, not only a slug. |
| BambooHR | `https://{company}.bamboohr.com/careers/list` | JSON list; detail per job. |
| Teamtailor | `{company}.teamtailor.com`, RSS or JSON feed | Feed is reported capped at 100 jobs. |
| Breezy HR | `{company}.breezy.hr` | List has no description; fetch each posting. |
| Rippling | `ats.rippling.com/{handle}/jobs` | Structured salary on many roles. |
| Pinpoint | `{slug}.pinpointhq.com` | Compensation fields available. |
| Later | Jobvite, iCIMS, Oracle HCM, SuccessFactors, Gem, Zoho Recruit | Enterprise long tail; add by demand. |

### Job boards with public feeds

Boards add volume fast, but each has terms. Store the board name on every job, show "via Remote OK" on the listing, and send the apply click to the board's own URL when its terms require that.

| Board | Feed | Terms to respect |
| --- | --- | --- |
| Remote OK | `https://remoteok.com/api` | Requires credit and a link back; feed is reported delayed 24 hours. |
| Jobicy | `https://jobicy.com/api/jobs` | Credit Jobicy with a link; apply button goes to the original job URL. |
| Arbeitnow | Public JSON job-board API on `arbeitnow.com` | Link back to Arbeitnow. Europe-heavy. |
| We Work Remotely | Official RSS feed | Latest 90 or so jobs; read their terms first. |
| Himalayas | `https://himalayas.app/jobs/api` | Read the attribution and terms section: several aggregators leave it out because the terms restrict passing jobs on. |
| Remotive | `https://remotive.com/api/remote-jobs` | Terms ask that jobs are not passed to third-party sites. Skip unless they grant permission. |
| Hacker News "Who is hiring" | Hacker News Algolia API, monthly thread | Free-text comments; parse with an LLM. |

### Y Combinator

Use YC as a company list first and a job source second.

- **Company list:** the community-run `https://yc-oss.github.io/api/companies/all.json` file lists every YC company with website, batch and a hiring flag, refreshed daily. Import it, then run ATS detection on each website. Most YC startups use Ashby, Greenhouse or Lever, so their jobs arrive through adapters you already have.
- **Work at a Startup:** `workatastartup.com` lists YC jobs publicly but offers no documented feed. Prefer the route above. If you scrape its public pages, do it slowly and check its terms.
- **On the site:** a "YC companies" filter and a batch badge (W24, S25) on each job. RemJobs has neither.

### LinkedIn

Do not build a LinkedIn scraper into this product. LinkedIn's User Agreement bans scraping by any means, its help pages name crawlers and bots specifically, and it has sued data companies over it. Your IPs get blocked, and a paid product built on it can be shut down by one legal letter.

You lose very little by skipping it:

1. **Same jobs, better source.** Companies write the job in their ATS and LinkedIn copies it. Covering the ATS platforms gives you those jobs earlier, with the direct apply link.
2. **Discovery by hand.** Use LinkedIn yourself to spot companies that are hiring, then add them to the company list.
3. **Licensed data.** If you need LinkedIn-only listings, buy from a data provider and ask them in writing what rights they hold.
4. **Distribution.** Add "Share on LinkedIn" to every job and post your best roles there. LinkedIn becomes a traffic source.

The same rule covers Indeed, Glassdoor and Naukri: their terms forbid scraping, so treat them as off limits and cover the employers directly.

## Company discovery

The company list is the real asset: every row is `company name, domain, ATS, slug`. The feeds are easy once you have the slugs.

1. **Seed lists.** Start with public directories: Y Combinator's company list, public GitHub lists of remote-friendly companies, and "companies using Greenhouse/Lever/Ashby" lists. Aim for 500 companies before building anything else.
2. **Careers-page detection.** For each company domain, fetch `/careers`, `/jobs` and the homepage, then look for links, iframes or scripts pointing to an ATS host. The slug is in that URL.
3. **Slug probing.** Guess the slug from the company name or domain (`acme`, `acmehq`, `acme-inc`) and call each ATS feed. A 200 with jobs confirms it; a 404 rules it out.
4. **Search discovery.** Search the web for pages hosted on ATS domains to find slugs you have never heard of. Use a search API for this, not scraping a search engine.
5. **Submissions.** An "Add your company" form on the site. Verify by running detection before accepting.

Detection patterns, one regex per ATS:

| ATS | URL pattern to look for |
| --- | --- |
| Greenhouse | `boards.greenhouse.io/{token}`, `job-boards.greenhouse.io/{token}`, `greenhouse.io/embed/job_board?for={token}` |
| Lever | `jobs.lever.co/{site}`, `jobs.eu.lever.co/{site}` |
| Ashby | `jobs.ashbyhq.com/{name}` |
| Workable | `apply.workable.com/{slug}`, `{slug}.workable.com` |
| SmartRecruiters | `jobs.smartrecruiters.com/{id}`, `careers.smartrecruiters.com/{id}` |
| Recruitee | `{company}.recruitee.com` |
| Personio | `{company}.jobs.personio.de`, `{company}.jobs.personio.com` |

Re-run detection every month for companies whose feed starts returning 404. Companies change ATS often.

## Database schema

Four tables carry the whole system: `companies`, `sources`, `jobs` and `fetch_runs`. A source is one place you fetch from, so a company ATS board and a job board are the same kind of row.

```sql
create table companies (
  id          bigint generated always as identity primary key,
  name        text not null,
  slug        text not null unique,          -- used in URLs
  domain      text unique,                   -- acme.com, the dedupe key for companies
  logo_url    text,
  yc_batch    text,                          -- 'W24', null when not YC
  created_at  timestamptz not null default now()
);

create table sources (
  id                    bigint generated always as identity primary key,
  company_id            bigint references companies(id),  -- null for job boards
  kind                  text not null check (kind in ('ats','board','custom')),
  provider              text not null,       -- 'greenhouse', 'workday', 'remoteok', 'jsonld'
  slug                  text,                -- ATS slug; null for boards
  url                   text,                -- full board URL (Workday, custom pages)
  status                text not null default 'active',   -- active | failing | dead
  consecutive_failures  int  not null default 0,
  last_success_at       timestamptz,
  next_fetch_at         timestamptz not null default now(),
  unique (provider, slug, url)
);

create table jobs (
  id               bigint generated always as identity primary key,
  public_id        text not null unique,     -- short hash for URLs
  company_id       bigint not null references companies(id),
  source_id        bigint not null references sources(id),
  source_job_id    text not null,            -- the id the source gives the job
  title            text not null,
  description_html text not null,
  description_text text not null,
  location_text    text,
  countries        text[] not null default '{}',     -- ISO codes
  remote_scope     text not null default 'unknown',  -- worldwide | region | country | hybrid | onsite | unknown
  category         text,                     -- engineering, design, sales ...
  seniority        text,                     -- intern, junior, mid, senior, lead
  employment_type  text,
  salary_min       numeric,
  salary_max       numeric,
  salary_currency  text,
  salary_period    text,                     -- year | month | hour
  apply_url        text not null,
  attribution      text,                     -- 'Remote OK' when the source needs credit
  content_hash     text not null,            -- detects edits
  dedupe_key       text not null,            -- same job seen through two sources
  canonical_job_id bigint references jobs(id),
  posted_at        timestamptz,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  closed_at        timestamptz,              -- null = open
  search           tsvector generated always as (
                     setweight(to_tsvector('english', title), 'A') ||
                     setweight(to_tsvector('english', description_text), 'C')
                   ) stored,
  unique (source_id, source_job_id)
);

create index jobs_open_recent on jobs (posted_at desc) where closed_at is null and canonical_job_id is null;
create index jobs_search on jobs using gin (search);
create index jobs_company on jobs (company_id) where closed_at is null;
create index jobs_dedupe on jobs (dedupe_key);
create index sources_due on sources (next_fetch_at) where status <> 'dead';

create table fetch_runs (
  id           bigint generated always as identity primary key,
  source_id    bigint not null references sources(id),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  status       text not null,                -- ok | not_found | error
  http_status  int,
  jobs_found   int, jobs_new int, jobs_changed int, jobs_closed int,
  error        text
);
```

Later tables, added in the phase that needs them: `users`, `saved_searches`, `alerts_sent`, `company_submissions`.

## Fetch and sync pipeline

One sync run handles one source: fetch its full list of open jobs, compare with the database, and write only the differences.

_(Diagram: one sync run · 7 steps, 1 decision. See the original guide doc.)_

1. **Pick due sources.** Select rows from `sources` where `next_fetch_at <= now()` and status is not `dead`. Run 10 at a time.
2. **Fetch.** Call the adapter with a 20-second timeout and three retries with backoff. Send a User-Agent that names your site and a contact email.
3. **Validate.** Parse the response with Zod. A shape you do not recognise is an error, not an empty list.
4. **Normalise and hash.** Turn each raw job into the common shape, then compute `content_hash` from title, description, location and salary.
5. **Upsert.** Match on `(source_id, source_job_id)`. No match: insert. Hash changed: update the fields. Hash same: only set `last_seen_at`.
6. **Close.** Any open job from this source that was not in the feed gets `closed_at = now()`.
7. **Record.** Write a `fetch_runs` row and set `next_fetch_at`.

Rules that prevent the common disasters:

- **A failed fetch never closes jobs.** Only a successful, validated response can close anything.
- **Guard against empty feeds.** If a source had 20 or more open jobs and the feed returns zero, treat it as an error and retry next run. Close them only after two empty runs in a row.
- **Back off failing sources.** Three failures in a row sets status `failing` and fetches daily. Fourteen days of 404 sets `dead` and queues the company for re-detection.
- **Adaptive schedule.** Sources that changed in the last three days are fetched every 6 hours; quiet ones every 24. This is how you beat a flat twice-a-day schedule with fewer requests.
- **Reopen, do not duplicate.** A closed job that reappears with the same source id gets `closed_at` cleared.

## Normalisation

Every source describes a job differently, so one module turns raw fields into the filters users search by. Use rules first and an LLM only for what rules cannot decide.

| Field | Rule | Fallback |
| --- | --- | --- |
| Description | Sanitise HTML (allow headings, lists, links, bold); strip scripts, styles and tracking pixels; derive plain text | None |
| Location | Split on `;`, `/`, `or`; match each part against a countries and cities table to get ISO codes | LLM for odd strings like "EMEA, flexible" |
| Remote scope | Use the source flag when present (Ashby `isRemote`, Lever `workplaceType`); otherwise keywords: "remote", "anywhere", "hybrid", "on-site" | LLM reads the first 1,500 characters |
| Salary | Use structured fields when given; otherwise regex for `$120k-150k`, `€60.000`, `12-18 LPA`; store min, max, currency, period | Leave null; never guess |
| Category | Keyword map on title: engineer, developer → engineering; designer → design; and so on for 12 categories | LLM for titles that match nothing |
| Seniority | Title keywords: intern, junior, senior, staff, lead, head, director | Default `mid` |
| Tech tags | Dictionary of about 300 skills matched in the description | None |
| Visa and country limits | Phrases like "must be authorised to work in", "US only", "visa sponsorship" | LLM, stored as a flag with the quoted evidence |

LLM calls are batched and cached by `content_hash`, so an unchanged job is never classified twice. A small, cheap model is enough. Budget roughly one call per new job that the rules could not settle.

### Deduplication across sources

The same job arrives through a company's ATS and through two job boards. Keep all rows, show one.

- `dedupe_key` = hash of company domain + normalised title (lowercase, no punctuation, no "(m/f/d)", no location suffix) + primary country.
- Among rows with the same key, the canonical one is chosen by source rank: company ATS first, custom careers page second, job board last.
- The others get `canonical_job_id` set and are hidden from listings. The job page shows "Also listed on Remote OK".
- Company matching is by domain. For board jobs with only a company name, look up the name in `companies`; create a new company only when nothing matches.

## Scraping custom careers pages

When a company has no supported ATS, work down this ladder and stop at the first step that returns jobs. Each step costs more and breaks more often than the one above it.

1. **ATS detection again.** Many "custom" pages embed an ATS in an iframe or load it by script. Search the HTML and script URLs for the patterns in the detection table.
2. **JSON-LD.** Look for `<script type="application/ld+json">` blocks with `"@type":"JobPosting"`. Companies add these for Google, and they contain title, description, location, salary and dates in a standard shape.
3. **Sitemap.** Fetch `/sitemap.xml`, keep URLs containing `/careers/`, `/jobs/` or `/positions/`, then read JSON-LD on each.
4. **The page's own API.** Load the page in Playwright once, record network calls that return JSON arrays with title-like fields, and save that endpoint in `sources.url`. Later runs call the endpoint directly with `fetch`.
5. **LLM extraction.** Render the page, convert it to markdown, and ask a model to return jobs as JSON matching the `RawJob` schema. Cache by page hash so an unchanged page costs nothing.
6. **Give up for now.** Mark the source `dead` with a reason. A long tail of broken scrapers costs more than the jobs are worth.

Behave like a guest on every site you fetch:

- Read `robots.txt` and skip disallowed paths.
- One request at a time per domain, at least two seconds apart.
- Identify yourself: `User-Agent: YourSiteBot/1.0 (+https://yoursite.com/bot; hello@yoursite.com)`.
- Send `If-None-Match` and `If-Modified-Since` so unchanged pages return 304.
- Stop on 403 or 429 and try again the next day. No proxy rotation, no CAPTCHA solving, no logged-in sessions.
- Publish a `/bot` page that explains what you collect and how a company can opt out.

## How this beats RemJobs

RemJobs reads company careers pages twice a day and locks the apply link behind a membership. Each row below is a place to do better.

| Area | RemJobs today | Build this |
| --- | --- | --- |
| Apply link | Paywalled | Free, direct to the company. Charge for alerts, resume tools and featured listings instead. |
| Sources | Company careers pages | Careers pages plus job boards plus YC, deduplicated, with a source badge |
| Freshness | Twice a day | Active companies every 6 hours; show "checked 3 hours ago" on each job |
| Remote detail | Not shown | Worldwide, region, country or hybrid; timezone; "hires from India" filter |
| Salary | As written | Parsed min and max, converted to the visitor's currency |
| Search | Keyword and filters | Keyword, filters and natural-language search using embeddings (`pgvector`) |
| Stale jobs | Not flagged | "Open 60+ days" and "reposted" labels, so users skip ghost jobs |
| Company pages | Role count | All open roles, hiring trend over 90 days, tech stack, YC batch |
| Alerts | Not seen on the site | Email or Telegram within an hour of a matching job |
| Speed | Client-rendered list with a "Loading jobs" state | Server-rendered pages that show jobs on first paint |
| Google | No structured data found on job pages | `JobPosting` JSON-LD on every job |

Pick one audience for launch. "Remote jobs that hire from India" is a strong one: few boards answer that question well, and the country-limit flag in the normaliser answers it.

## Website and SEO

Seven page types plus the graph explorer cover the product. The visual design for these lives in the linked Design artifact.

| Page | Route | What it shows |
| --- | --- | --- |
| Home | `/` | Search bar, top filters, newest jobs, counts by category |
| Search | `/jobs?q=&remote=&country=&category=&salary_min=` | Filter pill bar, job list with preview pane, pagination; filters live in the URL |
| Job | `/job/{company-slug}/{title-slug}-{public_id}` | Full description, facts panel, apply button, source and freshness, similar jobs |
| Company | `/company/{slug}` | Logo, description, all open roles, hiring trend |
| Category and location hubs | `/remote-{category}-jobs`, `/remote-jobs-in-{country}` | Programmatic SEO pages, one per combination with at least 10 jobs |
| Alerts | `/alerts` | Saved searches and delivery channel |
| Submit | `/add-company` | Form that runs ATS detection live |

SEO checklist:

- Server-render every job page and revalidate it when the job changes.
- Add `JobPosting` JSON-LD with `title`, `description`, `datePosted`, `validThrough`, `hiringOrganization`, `jobLocation` or `jobLocationType: TELECOMMUTE`, and `baseSalary` when known.
- Return HTTP 410 for closed jobs after 30 days; until then show "This job has closed" with similar open roles.
- Generate sitemaps in chunks of 10,000 URLs and resubmit daily.
- Canonical URL on every page; hidden duplicates redirect to the canonical job.
- Outbound apply clicks go through `/out/{public_id}` to count them, then redirect with `utm_source` set.

## Name and domain

The working name is **BranchRoles**: "roles" carries the search keyword and "branch" matches the graph explorer, where a search branches into skills, companies and jobs.

- **Domain check:** the `.com` registry returned no registration record for `branchroles.com` on the as-of date. That is a good sign, not a guarantee: confirm at a registrar and buy it the same day.
- **Already taken:** `rolegraph.com`, `rolebranch.com`, `flowroles.com`, `freshroles.com`, `firsthandjobs.com`, `hopjobs.com`, `srcjobs.com`, `roleweave.com`, `joblattice.com`, `roleatlas.com`.
- **Trademark:** not checked. Search the trademark register before printing the name anywhere.
- **SEO:** the name alone will not rank. Rankings come from the hub pages (`/backend-engineer-jobs-in-bengaluru`) and the `JobPosting` data on every job.

## Search filters

Filters sit in one horizontal bar of pill buttons under the header, the pattern people know from LinkedIn. A pill opens a small menu; a chosen value fills the pill and replaces its label.

| Filter | Options | Backed by |
| --- | --- | --- |
| Date posted | Any time, past 24 hours, past week, past month | `posted_at` |
| Experience level | Internship, entry, associate, mid-senior, director | `seniority` |
| Remote | Remote, hybrid, on-site | `remote_scope` |
| City | Type-ahead over the cities table | `job_locations.city` |
| Distance | Within 10, 25, 50 or 100 km of the chosen city or the visitor's location | PostGIS `ST_DWithin` on `job_locations.point` |
| Salary | Minimum, in the visitor's currency | `salary_min` |
| All filters | Company, category, YC only, visa, source, hide jobs open 60+ days | Remaining columns |

Distance needs coordinates: add a `job_locations` table (`job_id`, `city`, `country`, `point geography(Point,4326)`) with a GiST index, and geocode from a local GeoNames cities table. Remote-only jobs have no point and ignore the distance filter. Every filter lives in the URL, so a filtered search can be shared and indexed.

Results use a two-pane layout: the list on the left, the selected job on the right with its apply button, so nobody loses their place by opening a job.

## Graph explorer

The explorer draws a search as a tree built with React Flow (`@xyflow/react`): the search on the left, then skills, then companies, then jobs. It answers what a list cannot: which skills lead to the most roles nearby, and who is hiring for them.

| Part | Use |
| --- | --- |
| Canvas | React Flow with custom node components, `smoothstep` edges, `Background` dots, `Controls` and `MiniMap` |
| Layout | `dagre` or `elkjs`, left to right, re-run when a branch opens |
| Node types | `search`, `group` (skill, company, salary band or distance ring), `job`, `more` (loads the next 10) |
| Data | `GET /api/graph?group=skill&parent=...` plus the same filters as the list; returns child nodes with counts |
| Group by | Skill, company, salary band, distance |
| Selection | Clicking a job node opens the same preview pane as the list view |

Keep it fast and usable: load one level at a time, cap each branch at 10 children plus a "more" node, and offer the list view as the default for phones and screen readers.

**Phase 6b prompt for Claude Code**

```text
Add LinkedIn-style filters and the graph explorer. (1) Enable PostGIS; add job_locations (job_id, city, country, point geography(Point,4326)) with a GiST index; import a GeoNames cities table and geocode jobs from the normaliser's location output, caching by normalised string. (2) Replace the filter sidebar with a horizontal pill bar: Date posted, Experience level, Remote, City (type-ahead), Distance (10/25/50/100 km using ST_DWithin from the chosen city or browser geolocation), Salary, All filters, Reset. Active pills are filled and show their value; all state lives in the URL. (3) Make /jobs a two-pane view: list left, selected job right. (4) Build /explore with @xyflow/react: custom node types search, group, job and more; dagre left-to-right layout; smoothstep edges; Background, Controls and MiniMap; a Group by switch (skill, company, salary band, distance); GET /api/graph returns one level of children with counts, max 10 plus a more node; clicking a job node opens the preview pane. Follow the Explore graph and Search results artboards in the design. Keyboard: nodes are focusable buttons and arrow keys move between siblings.
```

## Deployment, scheduling and cost

Start on free tiers with no server, and move the worker to a small machine once runs take longer than a scheduled job allows.

| Stage | Sources | Setup | Rough monthly cost |
| --- | --- | --- | --- |
| Launch | Up to 2,000 | Vercel (site), Neon or Supabase (Postgres), GitHub Actions cron every 6 hours running `pnpm worker sync` | Free tiers, plus a domain |
| Growth | 2,000 to 20,000 | Worker on a small VPS or Railway with pg-boss as the queue; Playwright in the same container | Low tens of dollars |
| Scale | 20,000+ | Several workers, Meilisearch on its own machine, read replica for the site | Depends on traffic |

These costs are estimates from typical pricing; check each provider's current plans.

Operations to set up on day one:

- **Health page** at `/admin/health`: sources by status, jobs added and closed per day, sources failing longest. It reads `fetch_runs`.
- **Alarm** when total open jobs drop more than 10% in a day. That means an adapter broke, not that hiring collapsed.
- **Secrets** in environment variables: `DATABASE_URL`, `RESEND_API_KEY`, `LLM_API_KEY`. Never in the repo.
- **Backups**: daily Postgres snapshot. The company list took months to build; the jobs can be refetched.

## Legal and good-citizen rules

Public job postings are meant to be found, but each source has terms, and descriptions are the employer's text. This section is practical guidance, not legal advice; have a lawyer review before you charge money.

- **Link to the original, free.** Sending candidates to the employer's own posting is what employers want. Hiding that link behind payment is the pattern most likely to draw complaints.
- **Credit job boards** exactly as their terms say, and leave out boards whose terms forbid redistribution.
- **Skip sites that ban scraping**: LinkedIn, Indeed, Glassdoor, Naukri.
- **Honour removal requests within a day.** Keep an `opt_out` flag on companies and a public email address for it.
- **No personal data.** Strip recruiter names, emails and phone numbers from descriptions before storing.
- **Do not imply partnership.** Use company names and logos only to identify the employer; say plainly that listings are collected from public careers pages.
- **Privacy law applies to your users.** Alerts and accounts hold emails, so publish a privacy policy and offer deletion (GDPR in Europe, the DPDP Act in India).

## Personal apply agent

This product is now a private tool for your own job search, so on top of the job database sits an agent that finds a contact, writes the email with the Claude API, fills application forms, and tracks replies. Because it is private, skip the public-site work (hub pages, sitemaps, alerts for other users) and put a login on everything.

_(Diagram: apply agent · 6 steps, 1 approval. See the original guide doc.)_

The agent runs after every sync. You approve from a queue at first; once its drafts are reliably good, switch high-scoring matches to auto-send.

### What it needs from you, once

| Input | Used for |
| --- | --- |
| Resume PDF plus a `profile.json`: years of experience, skills, projects with numbers, links, notice period, current and expected salary, work authorisation, locations | Matching, email facts, form answers |
| Target rules: roles, minimum salary, cities and distance, remote or not, experience range, companies to avoid | Deciding which jobs to act on |
| Three emails you have written and liked | Voice for the drafts |
| `ANTHROPIC_API_KEY` in the environment | Claude API calls. Never commit it or paste it into a prompt. |
| Gmail OAuth consent on a mailbox you own | Sending and reading replies |

### Experience filter

The normaliser gains two fields, `min_years` and `max_years`, parsed from phrases like "3+ years" or "2 to 5 years" (rules first, Claude for unclear text). The filter bar gets an "Experience" pill in years (0 to 1, 1 to 3, 3 to 5, 5 to 8, 8+) beside the seniority pill, and the agent only acts on jobs where your years fall inside the range, with one year of stretch upward.

### Finding who to email

Work down this list and stop at the first hit. Store the source with every contact.

1. **The posting itself.** Many job descriptions and Hacker News hiring posts include an email. Keep these in a private `contacts` table instead of stripping them.
2. **Named hiring manager.** Ashby and YC job pages often name the hiring manager or founder.
3. **Company pages.** Careers, contact and team pages: `mailto:` links and addresses like `careers@`, `jobs@`, `hr@`, `talent@`.
4. **Pattern plus verification.** With a name and domain, build the likely address (`first@`, `first.last@`) and confirm it through an email-finder or verification API such as Hunter. Never send to an unverified guess: bounces damage your sender reputation fast.
5. **By hand.** A field in the dashboard where you paste a contact you found yourself, for example on LinkedIn.

Not allowed: scraping LinkedIn, Indeed or Naukri for people, or buying scraped lists. No contact found means the agent applies through the form only.

### Writing with the Claude API

Use the Anthropic TypeScript SDK with model names read from env (`CLAUDE_MODEL_FAST` for scoring, `CLAUDE_MODEL_DRAFT` for writing), so models can change without code changes. Check docs.claude.com for current model names and prices.

| Call | Model tier | Input | Output (structured JSON) |
| --- | --- | --- | --- |
| Score a job | Fast | Job, profile, target rules | `score` 0 to 100, reasons, missing requirements |
| Research | Fast | Company about page and the posting | Three specific facts worth mentioning |
| Draft email | Best writer | Job, research facts, profile, your sample emails | Subject, body under 130 words, which profile facts were used |
| Check draft | Fast | Draft plus profile | Pass or fail on: every claim traceable to the profile, one specific hook about the company, one clear ask, no flattery filler |
| Answer form question | Best writer | Question, profile | Answer, or `needs_human` when the profile has no fact for it |

Rules for every draft: only facts from `profile.json`, never invented experience; plain text; resume attached or linked; your real name and a line saying the reader can ask you not to follow up. Cache the profile and sample emails with prompt caching, since they repeat in every call.

### Sending through an email MCP server

Build a small MCP server named `mail` over the Gmail API, so the same tools work from the agent, Claude Code and the Claude desktop app.

| Tool | Does |
| --- | --- |
| `create_draft(to, subject, body, attachment)` | Saves a Gmail draft and returns its id |
| `send_draft(draft_id)` | Sends, but only when the database marks that draft approved |
| `search_threads(query)` / `get_thread(id)` | Finds replies and bounces |
| `label_thread(id, label)` | Tags threads: applied, replied, interview, rejected |

Sending rules, enforced in code and not left to the model:

- Start at 15 emails a day, spaced 5 to 12 minutes apart, weekdays 9:30 to 17:30 in the recipient's timezone. Raise slowly while bounces stay under 2%.
- One live contact per company. No second email to anyone who replied, bounced or asked you to stop; keep a `suppression` table.
- One follow-up after five working days of silence, in the same thread, then stop.
- Send from a domain mailbox with SPF, DKIM and DMARC set up, not a brand-new free account.

This is the part that decides whether the tool helps or hurts you. Hundreds of near-identical emails a day get a mailbox flagged as spam within a week, and anti-spam laws in many countries apply to unsolicited email. Fewer, specific emails get replies.

### Filling application forms

Playwright opens the job's own application page and fills it from `profile.json`.

- **Field mapping per ATS.** Greenhouse, Lever, Ashby and Workable forms have stable layouts: name, email, phone, resume upload, links. Map those once per platform.
- **Custom questions** go to Claude with the profile. If the profile lacks the fact, the application waits in the queue with the question shown to you, and your answer is saved to the profile for next time.
- **Review screenshot.** Before submit, the agent saves a screenshot of the filled form to the queue. Approve to submit.
- **Hard stops.** CAPTCHA, login wall, or a legal declaration: the agent pauses and hands you the open page. No CAPTCHA solving services.
- **Truthful answers only** for work authorisation, salary, notice period and experience.

### Tables to add

```sql
create table profile (id int primary key default 1, data jsonb not null, resume_path text not null, updated_at timestamptz not null default now());

create table contacts (
  id bigint generated always as identity primary key,
  company_id bigint not null references companies(id),
  name text, role text, email text not null,
  source text not null,                  -- posting | company_page | pattern_verified | manual
  verified boolean not null default false,
  unique (company_id, email)
);

create table applications (
  id bigint generated always as identity primary key,
  job_id bigint not null unique references jobs(id),
  score int not null,
  status text not null default 'queued', -- queued | needs_input | approved | emailed | form_submitted | replied | interview | rejected | skipped
  contact_id bigint references contacts(id),
  email_subject text, email_body text, gmail_thread_id text,
  form_answers jsonb, form_screenshot_path text,
  sent_at timestamptz, followup_sent_at timestamptz, replied_at timestamptz,
  created_at timestamptz not null default now()
);

create table suppression (email text primary key, reason text not null, added_at timestamptz not null default now());
```

### Dashboard

Three views behind your login: **Queue** (draft email and filled-form screenshot side by side, with Approve, Edit, Skip), **Pipeline** (applications by status, reply rate per week), and **Profile** (the facts the agent may use, plus questions it could not answer).

## Build plan for Claude Code

Build in ten phases, one Claude Code session per phase. Put this guide in the repo as `docs/GUIDE.md` and the CLAUDE.md below at the root, then paste each prompt in order. Do not start a phase until the previous one passes its check.

| Phase | Outcome | Check before moving on |
| --- | --- | --- |
| 0 | Repo skeleton | `pnpm install && pnpm test` passes |
| 1 | Database | Migrations run on a fresh Postgres |
| 2 | Three core adapters | Fixture tests pass; live smoke test returns jobs |
| 3 | Sync pipeline | Second run on same data writes zero changes |
| 4 | Normaliser and dedupe | 50 hand-labelled jobs, 90% or more fields correct |
| 5 | Company discovery | YC import yields 500 or more working sources |
| 6 | Website | Search, job and company pages render from the database |
| 7 | More sources | Second-wave ATS and job boards syncing |
| 8 | Custom-page scraper | 20 test companies, 70% or more return jobs |
| 9 | Alerts, SEO, launch | Sitemap valid; alert email arrives |

**Phase 0: skeleton**

```text
Read docs/GUIDE.md and CLAUDE.md. Create a pnpm monorepo with apps/web (Next.js App Router, TypeScript, Tailwind), apps/worker (Node 22 TypeScript CLI), packages/db (Drizzle + Postgres) and packages/adapters. Add ESLint, Prettier, Vitest, a docker-compose.yml with Postgres 16, and a .env.example. Add scripts: dev, build, test, lint, db:migrate, worker. Do not build features yet. Finish by running install, lint and test and showing me the output.
```

**Phase 1: database**

```text
Implement the schema from the "Database schema" section of docs/GUIDE.md in packages/db using Drizzle, with a generated SQL migration. Include every index and the generated tsvector column. Add a seed script that inserts 3 companies and their sources (one Greenhouse, one Lever, one Ashby) from a JSON file. Write a test that migrates a fresh database and runs the seed.
```

**Phase 2: core adapters**

```text
In packages/adapters, implement the AtsAdapter interface and RawJob type from docs/GUIDE.md, then adapters for Greenhouse, Lever (with EU host fallback) and Ashby using the endpoints in the "Data sources" table. Validate responses with Zod. For each adapter: download one real response for a well-known company, save it under fixtures/, and write Vitest tests against the fixture so tests never hit the network. Also implement detect() using the patterns in the "Company discovery" table, with tests. Add a CLI command `pnpm worker fetch <provider> <slug>` that prints normalised jobs as JSON.
```

**Phase 3: sync pipeline**

```text
Implement `pnpm worker sync` exactly as described in "Fetch and sync pipeline" in docs/GUIDE.md, including all five safety rules. Use p-limit for 10 concurrent sources and p-retry for backoff. Every run writes a fetch_runs row. Write integration tests against Postgres using a fake adapter for these cases: first run inserts; identical second run changes nothing; edited job updates; missing job closes; failed fetch closes nothing; empty feed for a 20-job source closes nothing on the first run; closed job reappearing reopens. Add a GitHub Actions workflow that runs sync every 6 hours.
```

**Phase 4: normaliser and dedupe**

```text
Implement the normaliser from the "Normalisation" section: HTML sanitising, location to ISO countries, remote_scope, salary parsing (USD, EUR, GBP, INR including LPA), category, seniority, tech tags, visa and country-limit flags. Rules first; put the LLM fallback behind an interface with a no-op default and cache results by content_hash. Implement dedupe_key and canonical selection as described. Write table-driven tests with at least 60 real-world strings for location and salary.
```

**Phase 5: company discovery**

```text
Build `pnpm worker discover`: (1) import companies from https://yc-oss.github.io/api/companies/all.json, storing name, website domain and batch; (2) for each company without a source, fetch its homepage and /careers and /jobs pages, run every adapter's detect(), and fall back to slug probing; (3) confirm a detected slug by calling the feed; (4) insert the source. Respect the politeness rules in "Scraping custom careers pages". Make it resumable and print a summary: companies checked, sources found by provider, not found.
```

**Phase 6: website**

```text
Build the pages in the "Website and SEO" table in apps/web, following the screens in the Design artifact I will paste as screenshots. Server components querying Postgres through packages/db. Search uses the tsvector column with filters for remote_scope, country, category, seniority, salary_min, YC only, and posted-within. Filters live in the URL. Job pages include JobPosting JSON-LD, the facts panel, source badge, "checked N hours ago", and a free apply button routed through /out/{public_id}. Add the health page at /admin/health behind a password from env. Make it fast: no client-side fetching for the first paint.
```

**Phase 7: more sources**

```text
Add adapters for Workable, SmartRecruiters (paginated, detail fetch per posting), Personio (XML), Recruitee, Workday (POST, paginated, detail per job, source identified by full board URL), BambooHR, Teamtailor, Breezy, Rippling and Pinpoint. For undocumented ones, first capture a real response into fixtures and show me before writing the adapter. Then add board adapters for Remote OK, Jobicy, Arbeitnow and We Work Remotely RSS as kind='board' sources, storing attribution and using the board's job URL as apply_url where its terms require. Do not add LinkedIn, Indeed, Glassdoor, Naukri, Remotive or Himalayas.
```

**Phase 8: custom careers pages**

```text
Implement the six-step ladder in "Scraping custom careers pages" as provider 'custom': embedded-ATS detection, JSON-LD JobPosting, sitemap crawl, Playwright network capture that saves the discovered JSON endpoint to sources.url, then LLM extraction to the RawJob schema cached by page hash. Enforce robots.txt, 2-second per-domain spacing, the bot User-Agent, conditional requests, and stop on 403/429. Add /bot explaining the crawler and opt-out.
```

**Phase 9: alerts, SEO, launch**

```text
Add email sign-in (magic link), saved searches, and an alerts worker that runs after each sync and emails new matching jobs through Resend, at most one email per user per hour. Add category and country hub pages for combinations with 10+ open jobs, chunked sitemaps, robots.txt, canonical tags, 410 for jobs closed over 30 days, and the open-jobs-dropped-10% alarm. Finish with a launch checklist in docs/LAUNCH.md covering env vars, backups, the privacy policy and the removal-request process.
```

**Phase 10: profile, experience filter, scoring**

```text
Add the tables from "Personal apply agent" in docs/GUIDE.md. Build /profile behind a single-user login (password from env): upload resume PDF, edit profile.json fields and target rules, paste three sample emails. Add min_years and max_years to jobs, parsed in the normaliser with rules first and a Claude fallback; add an Experience (years) pill to the filter bar. Add a claude client module using @anthropic-ai/sdk, reading ANTHROPIC_API_KEY, CLAUDE_MODEL_FAST and CLAUDE_MODEL_DRAFT from env; look up the current SDK usage for structured output and prompt caching in the Anthropic docs before writing it. Implement `pnpm worker score`: for new open jobs passing the target rules and experience range, call the scoring prompt and insert applications rows with status queued for scores of 70 or more. Tests use a fake claude client.
```

**Phase 11: contacts and the mail MCP server**

```text
Implement contact finding as the five-step ladder in docs/GUIDE.md, storing source and verified on each contact; the pattern step calls an email verification API whose key comes from env and is skipped when the key is missing. Do not scrape LinkedIn or any people database. Then build apps/mail-mcp: an MCP server over the Gmail API (OAuth desktop flow, token stored outside the repo) exposing create_draft, send_draft, search_threads, get_thread and label_thread. send_draft must refuse unless the applications row is approved, the recipient is not in suppression, and the daily cap and spacing rules in the guide allow it. Add a README showing how to register the server in Claude Code.
```

**Phase 12: drafting, approval queue, follow-ups**

```text
Implement `pnpm worker draft`: for queued applications with a verified contact, run research, draft and check calls as specified in the guide's Claude API table; a failed check redrafts once, then sets needs_input. Save subject and body on the application and create a Gmail draft through the mail MCP server. Build /queue: draft on the left, job on the right, Approve, Edit and Skip. Implement `pnpm worker send` (sends approved drafts within the sending rules) and `pnpm worker replies` (reads threads, sets replied, adds bounces and stop requests to suppression, sends one follow-up after five working days of silence). Add /pipeline with counts by status and weekly reply rate. Add an AUTO_SEND_MIN_SCORE env that is unset by default; when set, applications at or above it skip manual approval.
```

**Phase 13: form filling**

```text
Implement `pnpm worker apply` with Playwright for Greenhouse, Lever, Ashby and Workable application pages: map standard fields from profile.json, upload the resume, send custom questions to Claude with the profile, and set needs_input with the question when the profile has no supporting fact. Before submitting, save a full-page screenshot to the queue and wait for approval. Stop and set needs_input on CAPTCHA, login walls and legal declarations; never use CAPTCHA-solving services. Record form_answers and mark form_submitted only after the confirmation page is seen. Save every human answer back into profile.json.
```

## CLAUDE.md

Save this as `CLAUDE.md` in the repo root. Claude Code reads it at the start of every session, so the rules hold across all ten phases.

```markdown
# Job aggregator

A job board that syncs openings from company ATS feeds, job boards and careers pages into Postgres and serves them with Next.js. Full spec: docs/GUIDE.md. Read the relevant section before starting any task.

## Layout
- apps/web: Next.js App Router site
- apps/worker: CLI for sync, discover, alerts
- packages/db: Drizzle schema, migrations, queries
- packages/adapters: one file per source, plus fixtures/

## Commands
- pnpm dev | build | test | lint
- pnpm db:migrate
- pnpm worker sync | discover | fetch <provider> <slug>

## Rules
- TypeScript strict. No `any`. Validate every external response with Zod.
- Tests never hit the network. Adapters are tested against saved fixtures.
- A failed or unrecognised fetch must never close jobs.
- Never add scrapers for LinkedIn, Indeed, Glassdoor or Naukri.
- Crawler etiquette is mandatory: robots.txt, 2s per-domain spacing, identifying User-Agent, stop on 403/429. No proxies, no CAPTCHA solving.
- Apply links are free and point to the original posting.
- Private single-user tool: every page sits behind the login.
- Contact emails found in postings go to the contacts table, never into public pages or logs.
- The agent states only facts present in profile.json. It never invents experience.
- Email sending limits and the approval check live in code, not in prompts.
- No CAPTCHA solving. No LinkedIn, Indeed or Naukri scraping for jobs or people.
- ANTHROPIC_API_KEY and Gmail tokens come from env or files outside the repo.
- Schema changes go through a new migration; never edit an applied one.
- Secrets come from env vars only. Keep .env.example current.
- For an undocumented endpoint, capture a real response into fixtures and show it to me before writing code against it.

## Done means
- lint and tests pass
- new behaviour has a test
- you ran the command and showed the output
```

## Sources

Endpoints and terms were checked through web search on the as-of date above. Second-wave ATS paths and job-board terms come from third-party write-ups, so confirm each against the live site before coding.

- [RemJobs homepage and job pages](https://remjobs.works/): sourcing claims, refresh rate, paywall
- [Greenhouse Job Board API](https://developers.greenhouse.io/job-board.html)
- [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- [SmartRecruiters Posting API endpoints](https://developers.smartrecruiters.com/docs/endpoints)
- [Personio XML feed reference](https://developer.personio.de/reference/get_xml)
- [Recruitee Careers Site API authentication](https://docs.recruitee.com/reference/authentication-1): token deadline
- [Workable public jobs endpoint](https://workable.readme.io/docs/jobs-1)
- [Lever public postings, integration write-up](https://dev.to/zsevic/integration-with-lever-public-jobs-api-2mnn)
- [Workday CXS endpoint write-up](https://dev.to/udaninn/workday-job-boards-have-a-json-api-too-its-just-better-hidden-23fl)
- [Himalayas Remote Jobs API README](https://raw.githubusercontent.com/Himalayas-App/remote-jobs-api/main/README.md)
- [Remotive public API page](https://remotive.com/remote-jobs/api)
- [yc-oss company directory](https://yc-oss.github.io/api/companies/all.json)
- [LinkedIn: prohibited software and extensions](https://www.linkedin.com/help/linkedin/answer/a1341387)
- [Bloomberg Law on LinkedIn's scraping lawsuits](https://news.bloomberglaw.com/artificial-intelligence/linkedin-battles-online-scrapers-in-perpetual-struggle-over-data)
