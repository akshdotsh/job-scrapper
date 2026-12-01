# Launch checklist

Work through this once before relying on the tool. It is a private, single-user deployment:
every page sits behind the login, so the public-site steps of the original plan (hub pages,
sitemaps, multi-user sign-in) do not apply.

## 1. Environment variables

Set these where the site and the worker run (Vercel project settings, GitHub Actions secrets,
or `.env` on your own machine). `.env.example` describes every one.

| Variable                                                       | Needed by        | Notes                                                         |
| -------------------------------------------------------------- | ---------------- | ------------------------------------------------------------- |
| `DATABASE_URL`                                                 | site, worker     | Postgres with the `postgis` extension available               |
| `APP_PASSWORD`, `SESSION_SECRET`                               | site             | Without both, the site refuses every login                    |
| `SITE_URL`, `CONTACT_EMAIL`                                    | site, worker     | Shown in the bot's User-Agent and on `/bot`                   |
| `RESEND_API_KEY`, `ALERT_EMAIL`, `ALERT_FROM`                  | worker           | Alerts and the open-jobs alarm                                |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL_FAST`, `CLAUDE_MODEL_DRAFT` | worker           | Scoring, drafting, forms                                      |
| `GMAIL_OAUTH_CLIENT_PATH`, `GMAIL_TOKEN_PATH`                  | worker, mail MCP | Files outside the repo                                        |
| `MAIL_DAILY_CAP`, `MAIL_DEFAULT_TZ`, `AUTO_SEND_MIN_SCORE`     | worker           | Sending rules                                                 |
| `HUNTER_API_KEY`                                               | worker           | Optional email verification                                   |
| `DATA_DIR`                                                     | site, worker     | Resume and form screenshots; must be the same folder for both |

- [ ] No secret is committed: `git grep -n "sk-ant\|re_[A-Za-z0-9]\{20\}"` returns nothing.
- [ ] `.env` is not tracked (`git status` does not list it).

## 2. Database

- [ ] `pnpm db:migrate` ran against the production database and reported every migration.
- [ ] `pnpm db:seed` or your own company list is loaded; `pnpm worker geo:import` loaded the
      full cities table (needed for city search and the distance filter outside the 640
      seeded cities).
- [ ] The first `pnpm worker sync` finished and `/admin/health` shows sources as `active`.

## 3. Backups

The company list took effort to build; the jobs can be refetched.

- [ ] Daily Postgres snapshot is on (Neon and Supabase both offer point-in-time restore;
      on your own server, a nightly `pg_dump` to another disk).
- [ ] You have restored a snapshot once into a scratch database to prove it works.
- [ ] `DATA_DIR` (resume, screenshots) is included in whatever backs up the machine.

## 4. Scheduling

- [ ] `.github/workflows/sync.yml` runs every 6 hours with `DATABASE_URL` set as a secret.
      Past roughly 2,000 sources a run outgrows a scheduled job: move the worker to a small
      VPS or Railway and run the same command from cron.
- [ ] `pnpm worker discover` is run by hand or weekly to pick up companies queued for
      re-detection (their feed returned 404 for 14 days).
- [ ] The apply-agent commands run on your own machine, in this order, when you want them:
      `score`, `draft`, review at `/queue`, `send`, `replies`, `apply`.

## 5. Monitoring

- [ ] `/admin/health` loads: sources by status, jobs added and closed per day, sources
      failing longest.
- [ ] The alarm works: with `RESEND_API_KEY` and `ALERT_EMAIL` set, a drop of more than 10%
      in open jobs within a day emails you after the sync. It means an adapter broke.

## 6. Email sending, before the first real send

- [ ] You send from a mailbox on your own domain with SPF, DKIM and DMARC set up, not a
      brand-new free account.
- [ ] `MAIL_DAILY_CAP` is 15. Raise it slowly, and only while `/pipeline` shows bounces
      under 2%.
- [ ] `AUTO_SEND_MIN_SCORE` is unset. Leave it unset until the drafts in `/queue` are
      reliably good.
- [ ] You ran `pnpm worker draft` and read the drafts before approving any.
- [ ] You know the law that applies to unsolicited email where your recipients are. Fewer,
      specific emails get replies; hundreds of near-identical ones get a mailbox flagged.

## 7. Privacy policy

Even a private tool stores other people's data: contact emails found in postings and on
company pages.

- [ ] Contact emails stay in the `contacts` table and the `/queue` page. They are never
      written to logs or shown on job pages.
- [ ] If you ever open the site to other users, publish a privacy policy first and offer
      deletion (GDPR in Europe, the DPDP Act in India), and have a lawyer review the sourcing
      before charging money.

## 8. Removal requests

- [ ] `/bot` is reachable without logging in and shows `CONTACT_EMAIL`.
- [ ] When a company asks for removal, set its `opt_out` flag within a day (first statement
      below). The next sync closes its jobs and stops fetching its sources; opted-out
      companies are hidden from every listing immediately.
- [ ] When a person asks you to stop emailing, add them to the suppression list (second
      statement below). Replies that say so are caught automatically by
      `pnpm worker replies`.

```sql
update companies set opt_out = true where domain = 'their-domain.com';

insert into suppression (email, reason) values ('them@example.com', 'asked_to_stop');
```

## 9. Things this build does not verify for you

- Trademark and domain for the name "BranchRoles": not checked. Search the register and
  confirm the domain at a registrar before printing the name anywhere.
- Each job board's terms change. Re-read the terms of Remote OK, Jobicy, Arbeitnow and We
  Work Remotely before depending on them, and remove a board whose terms no longer allow it.
- Recruitee's public endpoint is documented to require a company token from 10 February
  2027; that adapter is temporary.
