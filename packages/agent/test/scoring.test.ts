import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applications, llmCache, type RemoteScope } from '@branchroles/db';
import { createTestDb, type TestDb } from '@branchroles/db/testing';
import {
  addExtraFact,
  ClaudeRefusalError,
  failedTargetRule,
  fakeClaudeClient,
  loadProfile,
  passesTargetRules,
  runScoring,
  saveProfile,
  targetRulesSchema,
  type RuleJob,
  type TargetRules,
} from '../src/index';
import { PROFILE, quiet, resetDb, seedCompany, seedJob, seedProfile } from './helpers';

const job = (overrides: Partial<RuleJob> = {}): RuleJob => ({
  title: 'Senior Backend Engineer',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  salaryPeriod: null,
  remoteScope: 'onsite',
  minYears: null,
  maxYears: null,
  ...overrides,
});
const company = { name: 'Acme Corp', slug: 'acme-corp' };
const targets = (overrides: Partial<TargetRules> = {}): TargetRules =>
  targetRulesSchema.parse({ ...overrides });
const me = { yearsOfExperience: 4 };

describe('passesTargetRules', () => {
  it('passes everything when no rule is set', () => {
    expect(passesTargetRules(job(), company, targets(), me)).toBe(true);
  });

  it('matches role keywords against the title, in any word order; an empty list means any', () => {
    const rules = targets({ roles: ['backend engineer', 'data engineer'] });
    expect(passesTargetRules(job(), company, rules, me)).toBe(true);
    expect(
      passesTargetRules(job({ title: 'Software Engineer, Backend' }), company, rules, me),
    ).toBe(true);
    expect(failedTargetRule(job({ title: 'Account Executive' }), company, rules, me)).toBe('role');
    // Whole words: "engineer" is not "engineering".
    expect(
      failedTargetRule(job({ title: 'Backend Engineering Manager' }), company, rules, me),
    ).toBe('role');
    expect(passesTargetRules(job({ title: 'Account Executive' }), company, targets(), me)).toBe(
      true,
    );
  });

  it('skips avoided companies by name or by slug', () => {
    expect(failedTargetRule(job(), company, targets({ avoidCompanies: ['acme corp'] }), me)).toBe(
      'avoid_company',
    );
    expect(failedTargetRule(job(), company, targets({ avoidCompanies: ['ACME-CORP'] }), me)).toBe(
      'avoid_company',
    );
    expect(passesTargetRules(job(), company, targets({ avoidCompanies: ['Globex'] }), me)).toBe(
      true,
    );
  });

  it('compares salary across currencies and lets unstated salaries through', () => {
    const rules = targets({ minSalary: 3_000_000, salaryCurrency: 'INR' }); // about 36,000 USD
    expect(passesTargetRules(job(), company, rules, me)).toBe(true);
    const usd = (max: number) =>
      job({ salaryMin: max - 5000, salaryMax: max, salaryCurrency: 'USD', salaryPeriod: 'year' });
    expect(passesTargetRules(usd(60_000), company, rules, me)).toBe(true);
    expect(failedTargetRule(usd(20_000), company, rules, me)).toBe('salary');
    // A monthly figure is annualised before comparing.
    const monthly = job({
      salaryMin: 400_000,
      salaryMax: null,
      salaryCurrency: 'INR',
      salaryPeriod: 'month',
    });
    expect(passesTargetRules(monthly, company, rules, me)).toBe(true);
    // An unknown currency cannot be compared, so it passes.
    const odd = job({ salaryMax: 10, salaryCurrency: 'XXX', salaryPeriod: 'year' });
    expect(passesTargetRules(odd, company, rules, me)).toBe(true);
  });

  it('applies the remote preference to remote_scope', () => {
    const scope = (remoteScope: RemoteScope) => job({ remoteScope });
    const remoteOnly = targets({ remote: 'remote' });
    expect(passesTargetRules(scope('worldwide'), company, remoteOnly, me)).toBe(true);
    expect(passesTargetRules(scope('country'), company, remoteOnly, me)).toBe(true);
    expect(failedTargetRule(scope('hybrid'), company, remoteOnly, me)).toBe('remote');
    expect(failedTargetRule(scope('unknown'), company, remoteOnly, me)).toBe('remote');
    const office = targets({ remote: 'onsite' });
    expect(passesTargetRules(scope('hybrid'), company, office, me)).toBe(true);
    expect(passesTargetRules(scope('unknown'), company, office, me)).toBe(true);
    expect(failedTargetRule(scope('region'), company, office, me)).toBe('remote');
    expect(passesTargetRules(scope('region'), company, targets({ remote: 'any' }), me)).toBe(true);
  });

  it('keeps jobs inside the experience range, with one year of stretch upward', () => {
    const range = (minYears: number | null, maxYears: number | null) => job({ minYears, maxYears });
    expect(passesTargetRules(range(3, 6), company, targets(), me)).toBe(true);
    expect(passesTargetRules(range(5, null), company, targets(), me)).toBe(true); // 4 years + 1 stretch
    expect(failedTargetRule(range(6, null), company, targets(), me)).toBe('experience');
    expect(failedTargetRule(range(0, 3), company, targets(), me)).toBe('experience'); // over-qualified
    expect(passesTargetRules(range(null, 4), company, targets(), me)).toBe(true);
  });
});

describe('with a database', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.destroy();
  });
  beforeEach(async () => {
    await resetDb(t);
  });

  describe('profile store', () => {
    it('returns null before anything is saved', async () => {
      expect(await loadProfile(t.db)).toBeNull();
    });

    it('saves, loads and updates the single row', async () => {
      await saveProfile(t.db, PROFILE, '/data/resume.pdf');
      await saveProfile(t.db, { ...PROFILE, sampleEmails: ['one'] }, '/data/resume-v2.pdf');
      const stored = await loadProfile(t.db);
      expect(stored?.resumePath).toBe('/data/resume-v2.pdf');
      expect(stored?.data.sampleEmails).toEqual(['one']);
      expect(stored?.data.profile.fullName).toBe('Asha Rao');
      expect(stored?.data.targets.distanceKm).toBe(25);
    });

    it('rejects data that does not fit the schema', async () => {
      const broken = { ...PROFILE, profile: { ...PROFILE.profile, fullName: '' } };
      await expect(saveProfile(t.db, broken, '/data/resume.pdf')).rejects.toThrow();
    });

    it('adds an extra fact and replaces the answer to a repeated question', async () => {
      await seedProfile(t);
      await addExtraFact(t.db, 'Do you need visa sponsorship?', 'No');
      await addExtraFact(t.db, 'do you need visa sponsorship? ', 'No, I am an Indian citizen');
      await addExtraFact(t.db, 'Notice period?', '30 days');
      const stored = await loadProfile(t.db);
      expect(stored?.data.profile.extraFacts).toEqual([
        { question: 'do you need visa sponsorship?', answer: 'No, I am an Indian citizen' },
        { question: 'Notice period?', answer: '30 days' },
      ]);
    });
  });

  describe('runScoring', () => {
    const scorer = (score: number) =>
      fakeClaudeClient(() => ({ score, reasons: ['r'], missing: ['m'] }));

    it('queues scores of 70 or more only, with the reasons', async () => {
      await seedProfile(t);
      const acme = await seedCompany(t);
      const strong = await seedJob(t, acme, { title: 'Backend Engineer' });
      const edge = await seedJob(t, acme, { title: 'Platform Engineer' });
      const weak = await seedJob(t, acme, { title: 'Sales Engineer' });
      const byTitle: Record<string, number> = {
        'Backend Engineer': 91,
        'Platform Engineer': 70,
        'Sales Engineer': 69,
      };
      const claude = fakeClaudeClient((req) => {
        const title = /Title: (.+)/.exec(req.user)?.[1] ?? '';
        return { score: byTitle[title] ?? 0, reasons: ['matches TypeScript'], missing: ['Kafka'] };
      });

      const summary = await runScoring(t.db, claude, { log: quiet });
      expect(summary).toEqual({ considered: 3, passedRules: 3, scored: 3, queued: 2 });

      const rows = await t.db.select().from(applications);
      expect(rows.map((r) => r.jobId).sort()).toEqual([strong.id, edge.id].sort());
      expect(rows.find((r) => r.jobId === strong.id)).toMatchObject({
        score: 91,
        status: 'queued',
        emailApproved: false,
        scoreReasons: { reasons: ['matches TypeScript'], missing: ['Kafka'] },
      });
      expect(rows.some((r) => r.jobId === weak.id)).toBe(false);

      // The fast tier, with the profile in the cached context and the job in the varying part.
      const call = claude.calls[0];
      expect(call?.tier).toBe('fast');
      expect(call?.cachedContext?.join('\n')).toContain('Ledger sync');
      expect(call?.user).toContain('Company: Acme');
      expect(call?.system).not.toContain('Asha');
    });

    it('does not score the same job again until the job or the profile changes', async () => {
      await seedProfile(t);
      const acme = await seedCompany(t);
      await seedJob(t, acme, { title: 'Backend Engineer' });
      const low = scorer(40);

      await runScoring(t.db, low, { log: quiet });
      const second = await runScoring(t.db, low, { log: quiet });
      expect(low.calls).toHaveLength(1);
      expect(second).toEqual({ considered: 1, passedRules: 1, scored: 0, queued: 0 });
      expect(await t.db.select().from(llmCache)).toHaveLength(1);

      // A changed profile gives a new cache key, so the job is scored again.
      await saveProfile(
        t.db,
        {
          ...PROFILE,
          profile: { ...PROFILE.profile, skills: [...PROFILE.profile.skills, 'Kafka'] },
        },
        '/nonexistent/resume.pdf',
      );
      const high = scorer(88);
      const third = await runScoring(t.db, high, { log: quiet });
      expect(high.calls).toHaveLength(1);
      expect(third.queued).toBe(1);

      // Queued jobs have an application and are never considered again.
      const fourth = await runScoring(t.db, high, { log: quiet });
      expect(fourth.considered).toBe(0);
      expect(high.calls).toHaveLength(1);
    });

    it('considers only open, canonical jobs of companies that have not opted out', async () => {
      await seedProfile(t);
      const acme = await seedCompany(t);
      const optedOut = await seedCompany(t, { optOut: true });
      const open = await seedJob(t, acme);
      await seedJob(t, acme, { closedAt: new Date('2026-01-01T00:00:00Z') });
      await seedJob(t, acme, { canonicalJobId: open.id });
      await seedJob(t, optedOut);
      const claude = scorer(90);
      const summary = await runScoring(t.db, claude, { log: quiet });
      expect(summary).toEqual({ considered: 1, passedRules: 1, scored: 1, queued: 1 });
    });

    it('applies the target rules before spending a model call', async () => {
      await seedProfile(t, {
        ...PROFILE,
        targets: targetRulesSchema.parse({ roles: ['backend'] }),
      });
      const acme = await seedCompany(t);
      await seedJob(t, acme, { title: 'Backend Engineer' });
      await seedJob(t, acme, { title: 'Recruiter' });
      await seedJob(t, acme, { title: 'Staff Backend Engineer', minYears: 10 });
      const claude = scorer(90);
      const summary = await runScoring(t.db, claude, { log: quiet });
      expect(summary).toEqual({ considered: 3, passedRules: 1, scored: 1, queued: 1 });
    });

    it('requires a location within the distance of a target city, except for remote jobs', async () => {
      // Bengaluru; a point about 9 km away; and Mumbai, about 840 km away.
      await t.sql`insert into cities (id, name, ascii_name, country, point) values
        (1277333, 'Bengaluru', 'Bengaluru', 'IN', ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography)`;
      await seedProfile(t, {
        ...PROFILE,
        targets: targetRulesSchema.parse({ cityIds: [1277333], distanceKm: 25 }),
      });
      const acme = await seedCompany(t);
      const near = await seedJob(t, acme, { title: 'Near', remoteScope: 'onsite' });
      const far = await seedJob(t, acme, { title: 'Far', remoteScope: 'hybrid' });
      await seedJob(t, acme, { title: 'Nowhere', remoteScope: 'unknown' });
      await seedJob(t, acme, { title: 'Remote', remoteScope: 'worldwide' });
      await t.sql`insert into job_locations (job_id, city, country, point) values
        (${near.id}, 'Whitefield', 'IN', ST_SetSRID(ST_MakePoint(77.68, 12.97), 4326)::geography),
        (${far.id}, 'Mumbai', 'IN', ST_SetSRID(ST_MakePoint(72.8777, 19.076), 4326)::geography)`;

      const claude = scorer(90);
      const summary = await runScoring(t.db, claude, { log: quiet });
      expect(summary).toMatchObject({ considered: 4, passedRules: 2, queued: 2 });
      const titles = claude.calls.map((c) => /Title: (.+)/.exec(c.user)?.[1]).sort();
      expect(titles).toEqual(['Near', 'Remote']);
    });

    it('skips one bad job and carries on', async () => {
      await seedProfile(t);
      const acme = await seedCompany(t);
      await seedJob(t, acme, { title: 'Refused' });
      await seedJob(t, acme, { title: 'Fine' });
      const logged: string[] = [];
      const claude = fakeClaudeClient((req) => {
        if (req.user.includes('Title: Refused')) throw new ClaudeRefusalError(null);
        return { score: 80, reasons: [], missing: [] };
      });
      const summary = await runScoring(t.db, claude, { log: (m) => logged.push(m) });
      expect(summary).toMatchObject({ scored: 2, queued: 1 });
      expect(logged).toHaveLength(1);
      // Nothing was cached for the failed job: it is tried again next run.
      expect(await t.db.select().from(llmCache)).toHaveLength(0);
    });

    it('stops making model calls at the limit and honours a custom threshold', async () => {
      await seedProfile(t);
      const acme = await seedCompany(t);
      for (let i = 0; i < 3; i += 1) await seedJob(t, acme, { title: `Engineer ${i}` });
      const claude = scorer(60);
      const limited = await runScoring(t.db, claude, { limit: 2, log: quiet });
      expect(limited).toMatchObject({ scored: 2, queued: 0 });
      // The two cached results are reused against the lower threshold without new calls.
      const lowered = await runScoring(t.db, claude, { minScore: 50, limit: 0, log: quiet });
      expect(lowered).toMatchObject({ scored: 0, queued: 2 });
      expect(claude.calls).toHaveLength(2);
    });

    it('refuses to run without a profile', async () => {
      await expect(runScoring(t.db, scorer(90), { log: quiet })).rejects.toThrow(/No profile/);
    });
  });
});
