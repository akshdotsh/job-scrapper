# mail MCP server

An MCP server named `mail`, over stdio, on top of the Gmail API. It gives the apply agent, Claude
Code and the Claude desktop app the same five tools:

| Tool                                          | Does                                                        |
| --------------------------------------------- | ----------------------------------------------------------- |
| `create_draft(to, subject, body, attachment)` | Saves a Gmail draft and returns its id                      |
| `send_draft(draft_id)`                        | Sends, but only when the database marks that draft approved |
| `search_threads(query)` / `get_thread(id)`    | Finds replies and bounces                                   |
| `label_thread(id, label)`                     | Tags threads: `applied`, `replied`, `interview`, `rejected` |

## What `send_draft` will and will not do

The rules are in code (`packages/agent/src/mail/send.ts`), not in a prompt. `send_draft` looks
the draft up in the `applications` table and returns an error result naming the rule unless all
of these hold:

- the application exists, `email_approved` is true and its status is `approved`
- it has a verified contact, and the recipient is not in the `suppression` table
- no other application at the same company is `emailed`, `replied` or `interview`
- fewer than `MAIL_DAILY_CAP` emails (default 15, never more than 50) went out in the last 24 hours
- 5 to 12 minutes have passed since the last email
- it is a weekday between 09:30 and 17:30 where the recipient is

A draft made with `create_draft` belongs to no application, so `send_draft` refuses it: review
and send it yourself in Gmail. `create_draft` refuses recipients on the suppression list, and
attaches PDF files only.

## Setup

### 1. Create a Google Cloud OAuth desktop client

1. In the [Google Cloud console](https://console.cloud.google.com/) create a project (or pick one).
2. APIs and Services, Library: enable the **Gmail API**.
3. APIs and Services, OAuth consent screen: choose **External** (or **Internal** on a Google
   Workspace domain), fill in the app name and your email, and add the mailbox you will send
   from as a **test user**.
4. APIs and Services, Credentials, Create credentials, **OAuth client ID**, application type
   **Desktop app**. Download the JSON.
5. Save the JSON **outside this repository**, for example
   `%APPDATA%\branchroles\gmail-oauth-client.json` on Windows or
   `~/.config/branchroles/gmail-oauth-client.json` elsewhere. The server refuses a client file or
   a token kept inside the repo, so neither can be committed by accident.

The server asks for two scopes only: `gmail.compose` (drafts and sending) and `gmail.modify`
(reading threads and labelling them).

While the consent screen is in "Testing" status, Google expires the refresh token after about
a week and the consent has to be repeated. Check Google's current documentation for how to make
it last (an Internal app on Workspace, or publishing the app).

Send from a domain mailbox with SPF, DKIM and DMARC set up, not a brand-new free account.

### 2. Environment variables

Put these in the repo's `.env` (it is not committed) or in your shell:

| Variable                  | Needed | Meaning                                                                                                     |
| ------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | yes    | The Postgres database the worker and the website use                                                        |
| `GMAIL_OAUTH_CLIENT_PATH` | yes    | Path of the OAuth desktop client JSON from step 1                                                           |
| `GMAIL_TOKEN_PATH`        | no     | Where the token is saved. Default: `gmail-token.json` in `%APPDATA%\branchroles` or `~/.config/branchroles` |
| `MAIL_FROM`               | no     | A `From` header such as `Your Name <you@yourdomain.com>`. Default: Gmail uses the account's own address     |
| `MAIL_DAILY_CAP`          | no     | Emails per 24 hours. Default 15. Raise it slowly, and only while the bounce rate stays under 2%             |
| `MAIL_DEFAULT_TZ`         | no     | IANA zone used when a job's country is unknown. Default `Asia/Kolkata`                                      |

### 3. Run the consent flow once

```bash
corepack pnpm exec tsx --env-file-if-exists=.env apps/mail-mcp/src/auth.ts
```

It prints a Google URL. Open it, choose the mailbox, approve. Google redirects to a temporary
port on `127.0.0.1` and the token is saved to `GMAIL_TOKEN_PATH` (owner-only permissions where
the OS supports them). Run it again any time Google says the token is expired or revoked.

### 4. Register the server in Claude Code

From the repository root:

```bash
claude mcp add mail -- corepack pnpm --silent mail-mcp
```

or, per project, in `.mcp.json` at the repo root:

```json
{
  "mcpServers": {
    "mail": {
      "command": "corepack",
      "args": ["pnpm", "--silent", "mail-mcp"]
    }
  }
}
```

Notes:

- `--silent` matters: without it pnpm prints a banner on stdout, which is where the MCP
  protocol travels.
- The script reads `.env` from the current directory, so the server must start in the repo
  root. To register it from elsewhere, add `--dir <path to this repo>` after `pnpm`.
- On Windows, if Claude Code cannot start `corepack` directly, use `"command": "cmd"` with
  `"args": ["/c", "corepack", "pnpm", "--silent", "mail-mcp"]`.
- The exact `claude mcp add` flags above were written from the standard form and not checked
  against `claude mcp add --help` on this machine. Run that command if it is rejected.

The server starts even before the database or Gmail are configured, so the tools are listed
straight away; the first tool call tells you what is missing.

## Development

```bash
corepack pnpm --filter @branchroles/mail-mcp typecheck
corepack pnpm exec vitest run apps/mail-mcp
```

The tests use an in-memory mailbox (`fakeMail()` from `@branchroles/agent`) and an in-memory MCP
transport. They never contact Gmail.
