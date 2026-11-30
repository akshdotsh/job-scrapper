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
