# BranchRoles

A private job-search tool. It pulls openings from companies' own careers systems (ATS feeds),
a few job boards and custom careers pages into Postgres, serves them on a searchable site
with a graph explorer, and runs a personal apply agent that scores jobs against your profile,
drafts emails with the Claude API and fills application forms, all behind your approval.

The full specification is [docs/GUIDE.md](docs/GUIDE.md). Rules for working in this repo are
in [CLAUDE.md](CLAUDE.md). Before going live, work through [docs/LAUNCH.md](docs/LAUNCH.md).

## Layout

| Path                  | What it is                                                                         |
| --------------------- | ---------------------------------------------------------------------------------- |
| `apps/web`            | Next.js site: search, job and company pages, graph explorer, apply-agent dashboard |
| `apps/worker`         | CLI: sync, discover, alerts, score, draft, send, replies, apply                    |
| `apps/mail-mcp`       | MCP server `mail` over the Gmail API (drafts, approved sends, threads, labels)     |
| `packages/db`         | Drizzle schema, SQL migrations, job search query, seed data                        |
| `packages/adapters`   | One file per source (ATS platforms and job boards), plus fixtures                  |
| `packages/normalizer` | Raw job to common shape: location, remote scope, salary, category, tags            |
| `packages/crawler`    | Polite fetcher, ATS detection, the custom careers-page ladder                      |
| `packages/agent`      | Claude client, scoring, contact finding, drafting, sending rules, form filling     |

## First run

Requirements: Node 22 or newer, Docker, and pnpm (`corepack enable` gives you the pinned version).

```sh
pnpm install
cp .env.example .env          # then set APP_PASSWORD and SESSION_SECRET
pnpm db:up                    # Postgres 16 + PostGIS in Docker
pnpm db:migrate
pnpm db:seed                  # 3 companies (Greenhouse, Lever, Ashby) and 640 cities
pnpm worker sync              # fetch their jobs
pnpm dev                      # http://localhost:3000, log in with APP_PASSWORD
```

## Commands

| Command                                              | Does                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm dev` / `build` / `test` / `lint` / `typecheck` | The usual                                                                                      |
| `pnpm db:up` / `db:migrate` / `db:seed`              | Local database                                                                                 |
| `pnpm worker sync`                                   | Fetch every source that is due, write the differences, send alerts                             |
| `pnpm worker fetch <provider> <slug-or-url>`         | Print one source's normalised jobs as JSON; writes nothing                                     |
| `pnpm worker discover`                               | Import the YC company list, then detect an ATS for companies with no source                    |
| `pnpm worker import-companies <file>`                | Queue a seed list (name + website) for detection, e.g. `packages/db/seed/india-companies.json` |
| `pnpm worker geo:import`                             | Load all 34,000 GeoNames cities (the seed has 640)                                             |
| `pnpm worker alerts`                                 | Email new jobs that match your saved searches                                                  |
| `pnpm worker score`                                  | Score new jobs against your profile; queue matches of 70 or more                               |
| `pnpm worker draft`                                  | Find a contact and draft an email for each queued application                                  |
| `pnpm worker send`                                   | Send approved drafts within the cap, spacing and working-hours rules                           |
| `pnpm worker replies`                                | Read replies and bounces; send the single follow-up                                            |
| `pnpm worker apply`                                  | Fill application forms for review; submit the ones you approved                                |
| `pnpm mail-mcp`                                      | Run the `mail` MCP server (see `apps/mail-mcp/README.md`)                                      |

Tests need the local Postgres running (`pnpm db:up`): each test file creates its own
database and drops it afterwards. Tests never touch the network; adapters are tested against
saved real responses in `fixtures/`.

## Running without your own machine

Two scheduled GitHub Actions do the fetching: `sync.yml` every 6 hours and `discover.yml`
daily (200 more companies checked for a careers system each day). Both need one repository
secret, `DATABASE_URL`, set to the hosted database's connection string. Without it the
workflows cannot reach the database and nothing is fetched unless you run the commands
yourself.

## Sources

Company ATS platforms: Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee,
Personio, Workday, BambooHR, Teamtailor, Breezy HR, Rippling, Pinpoint. Job boards, credited
on every listing: Remote OK, Jobicy, Arbeitnow, We Work Remotely, and the monthly Hacker News "Who is hiring"
thread. Custom careers pages go
through a ladder: embedded ATS, JSON-LD, sitemap, the page's own API, then LLM extraction.

LinkedIn, Indeed, Glassdoor and Naukri are never scraped, for jobs or for people: their terms
forbid it. Remotive and Himalayas are left out because their terms restrict passing jobs on.

## How the apply agent stays safe

- Nothing is emailed or submitted without your approval, unless you set `AUTO_SEND_MIN_SCORE`.
- The sending limits are enforced in code: 15 emails a day to start, 5 to 12 minutes apart,
  weekdays 09:30 to 17:30 in the recipient's timezone, one live contact per company, one
  follow-up after five working days, and a suppression list for bounces and stop requests.
- The agent states only facts present in your profile. A form question the profile cannot
  answer waits for you, and your answer is saved for next time.
- It stops at CAPTCHAs, login walls and legal declarations and hands the page to you.

## Data and credits

City data comes from [GeoNames](https://www.geonames.org/) under CC BY 4.0. Job listings are
collected from employers' public careers pages and link to the original posting for free.
A company can ask for removal at the address on `/bot`; set `opt_out` on its row to honour it.
