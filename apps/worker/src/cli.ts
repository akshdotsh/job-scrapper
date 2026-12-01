// `pnpm worker <command>`: every scheduled and manual job of the system.
import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import {
  createGmailProvider,
  createHunterVerifier,
  processReplies,
  runDrafting,
  runScoring,
  runSending,
} from '@branchroles/agent';
import { openApplicationPage, runApply } from '@branchroles/agent/apply';
import { asPageFetcher } from '@branchroles/crawler';
import { checkOpenJobsDrop, createResendMailer, runAlerts, sendDropAlarm } from './alerts';
import { createWorkerContext, type WorkerContext } from './context';
import { discoverSources, importCompanyList, importYcCompanies } from './discover';
import { importGeoNames } from './geo-import';
import { runSync } from './sync/pipeline';

const program = new Command('worker').description('BranchRoles worker');

/** Opens the context, runs the command, and always closes the database. */
async function withContext(run: (ctx: WorkerContext) => Promise<void>): Promise<void> {
  const ctx = await createWorkerContext();
  try {
    await run(ctx);
  } finally {
    await ctx.close();
  }
}

function requireClaude(ctx: WorkerContext) {
  if (!ctx.claude)
    throw new Error('ANTHROPIC_API_KEY is not set. Add it to .env to use this command.');
  return ctx.claude;
}

const int = (value: string) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Expected a positive number, got "${value}"`);
  return n;
};

program
  .command('sync')
  .description('Fetch every source that is due and write the differences')
  .option('--source <id>', 'sync one source by id, due or not', int)
  .option('--limit <n>', 'at most this many sources', int)
  .option('--no-alerts', 'skip the alerts email and the open-jobs alarm')
  .option('--all', 'every live source, due or not')
  .option('--force', 'rewrite jobs even when unchanged, e.g. after the normaliser rules change')
  .action(
    async (opts: {
      source?: number;
      limit?: number;
      alerts: boolean;
      all?: boolean;
      force?: boolean;
    }) => {
      await withContext(async (ctx) => {
        const summary = await runSync(
          {
            db: ctx.db,
            registry: ctx.registry,
            normalize: ctx.normalize,
            log: console.error,
            force: opts.force,
          },
          { sourceId: opts.source, limit: opts.limit, all: opts.all },
        );
        console.log(
          `Synced ${summary.sources} sources: ${summary.ok} ok, ${summary.notFound} not found, ` +
            `${summary.errors} errors. Jobs: ${summary.found} found, ${summary.added} new, ` +
            `${summary.changed} changed, ${summary.closed} closed.`,
        );
        if (!opts.alerts) return;
        const mailer = await createResendMailer();
        const check = await checkOpenJobsDrop(ctx.db);
        if (check.alarm) {
          console.error(
            `ALARM: open jobs dropped ${Math.round(check.drop * 100)}% in a day ` +
              `(${check.openDayAgo} to ${check.openNow}). An adapter probably broke.`,
          );
          await sendDropAlarm(check, mailer);
        }
        const alerts = await runAlerts(ctx.db, mailer);
        console.log(
          alerts.emailed
            ? `Alerts: emailed ${alerts.matches} new matching jobs.`
            : `Alerts: no email (${alerts.reason}).`,
        );
      });
    },
  );

program
  .command('fetch <provider> <slugOrUrl>')
  .description('Fetch one source and print its normalised jobs as JSON (writes nothing)')
  .action(async (provider: string, slugOrUrl: string) => {
    await withContext(async (ctx) => {
      const adapter = ctx.registry.get(provider);
      if (!adapter) {
        const known = ctx.registry
          .all()
          .map((a) => a.provider)
          .join(', ');
        throw new Error(`Unknown provider "${provider}". Known: ${known}`);
      }
      const isUrl = /^https?:\/\//i.test(slugOrUrl);
      const raw = await adapter.fetch({
        slug: isUrl ? null : slugOrUrl,
        url: isUrl ? slugOrUrl : null,
      });
      if (raw === null) {
        console.error(`Not found: ${provider} has no board for "${slugOrUrl}" (404).`);
        process.exitCode = 1;
        return;
      }
      const normalised = [];
      for (const job of raw) {
        normalised.push({
          sourceId: job.sourceId,
          applyUrl: job.applyUrl,
          postedAt: job.postedAt,
          ...(await ctx.normalize(job)),
        });
      }
      console.log(JSON.stringify(normalised, null, 2));
    });
  });

program
  .command('discover')
  .description('Import YC companies, then detect an ATS for companies that have no source')
  .option('--limit <n>', 'companies to check this run', int, 200)
  .option('--no-import', 'skip the YC import and only run detection')
  .action(async (opts: { limit: number; import: boolean }) => {
    await withContext(async (ctx) => {
      if (opts.import) {
        const yc = await importYcCompanies(ctx.db, ctx.http);
        console.log(
          `YC import: ${yc.seen} listed, ${yc.imported} new, ${yc.updated} updated, ${yc.skipped} skipped.`,
        );
      }
      const summary = await discoverSources(
        { db: ctx.db, fetcher: ctx.fetcher, registry: ctx.registry, log: console.error },
        { limit: opts.limit },
      );
      const providers = Object.entries(summary.byProvider)
        .map(([provider, count]) => `${provider} ${count}`)
        .join(', ');
      console.log(
        `Discovery: ${summary.checked} companies checked, ${summary.found} sources found` +
          `${providers ? ` (${providers})` : ''}, ${summary.notFound} not found.`,
      );
    });
  });

program
  .command('import-companies <file>')
  .description('Queue a seed list of companies (JSON: name + website) for ATS detection')
  .action(async (file: string) => {
    await withContext(async (ctx) => {
      const data: unknown = JSON.parse(await readFile(file, 'utf8'));
      const result = await importCompanyList(ctx.db, data);
      console.log(
        `Company list: ${result.listed} listed, ${result.added} new, ${result.queued} queued ` +
          `again, ${result.skipped} skipped. Run "pnpm worker discover --no-import" next.`,
      );
    });
  });

program
  .command('geo:import')
  .description('Load the full GeoNames cities table (replaces the bundled seed list)')
  .option('--file <path>', 'use a local cities15000.zip or .txt instead of downloading')
  .action(async (opts: { file?: string }) => {
    await withContext(async (ctx) => {
      const count = await importGeoNames(ctx.db, { file: opts.file });
      console.log(`Imported ${count} cities.`);
    });
  });

program
  .command('alerts')
  .description('Email new jobs that match the saved searches (at most one email per hour)')
  .action(async () => {
    await withContext(async (ctx) => {
      const result = await runAlerts(ctx.db, await createResendMailer());
      console.log(
        result.emailed
          ? `Emailed ${result.matches} new matching jobs.`
          : `No email sent: ${result.reason}.`,
      );
    });
  });

program
  .command('score')
  .description('Score new open jobs against your profile and queue the good matches')
  .option('--limit <n>', 'at most this many jobs', int)
  .action(async (opts: { limit?: number }) => {
    await withContext(async (ctx) => {
      const result = await runScoring(ctx.db, requireClaude(ctx), { limit: opts.limit });
      console.log(`Scoring: ${JSON.stringify(result)}`);
    });
  });

program
  .command('draft')
  .description('Find a contact and draft an email for each queued application')
  .option('--limit <n>', 'at most this many applications', int)
  .action(async (opts: { limit?: number }) => {
    await withContext(async (ctx) => {
      const result = await runDrafting(
        ctx.db,
        {
          claude: requireClaude(ctx),
          pages: asPageFetcher(ctx.fetcher),
          mail: process.env.GMAIL_OAUTH_CLIENT_PATH ? createGmailProvider() : undefined,
          verifier: createHunterVerifier(process.env),
        },
        { limit: opts.limit },
      );
      console.log(`Drafting: ${JSON.stringify(result)}`);
    });
  });

program
  .command('send')
  .description('Send approved drafts, within the daily cap, spacing and working-hours rules')
  .action(async () => {
    await withContext(async (ctx) => {
      const result = await runSending(ctx.db, createGmailProvider());
      console.log(`Sending: ${JSON.stringify(result)}`);
    });
  });

program
  .command('replies')
  .description('Read replies and bounces, update statuses, and send the one follow-up')
  .action(async () => {
    await withContext(async (ctx) => {
      const result = await processReplies(ctx.db, createGmailProvider(), {
        claude: ctx.claude ?? undefined,
      });
      console.log(`Replies: ${JSON.stringify(result)}`);
    });
  });

program
  .command('apply')
  .description('Fill application forms for review, and submit the ones you approved')
  .option('--limit <n>', 'at most this many applications', int)
  .action(async (opts: { limit?: number }) => {
    await withContext(async (ctx) => {
      const result = await runApply(
        ctx.db,
        { claude: requireClaude(ctx), open: openApplicationPage },
        { limit: opts.limit },
      );
      console.log(`Apply: ${JSON.stringify(result)}`);
    });
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
