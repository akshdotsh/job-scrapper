// Graph explorer data: one level of a tree at a time.
//   search -> groups (skill | salary band | distance ring) -> companies -> jobs
//   search -> companies -> jobs                      (when grouping by company)
// Node ids carry their own path ("c:acme@g:skill:Go"), so the API needs no server state.
import { sql, type SQL } from 'drizzle-orm';
import {
  countJobs,
  jobConditions,
  salaryUsdSql,
  usdPerUnit,
  type Db,
  type JobFilters,
} from '@branchroles/db';
import { plural, remoteWord, salaryShort } from '../format';
import { jobPath } from '../urls';

export const GRAPH_GROUPS = ['skill', 'company', 'salary', 'distance'] as const;
export type GraphGroup = (typeof GRAPH_GROUPS)[number];

export const GROUP_LABELS: Record<GraphGroup, string> = {
  skill: 'Skill',
  company: 'Company',
  salary: 'Salary band',
  distance: 'Distance',
};

/** Children shown per branch before a "more" node takes over. */
export const GRAPH_PAGE = 10;

export const ROOT_ID = 'root';

export type GraphNodeKind = 'skill' | 'salary' | 'distance' | 'company' | 'job' | 'more';

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  /** Second line: "38 jobs", "2 roles, 7 km away", "₹45 to 60 LPA, remote". */
  sub: string | null;
  count: number | null;
  /** Job nodes: the public id, for the preview pane, and the job page path. */
  publicId?: string;
  href?: string;
  /** More nodes: the offset that loads the next page of the parent's children. */
  offset?: number;
}

export interface GraphLevel {
  parent: string;
  children: GraphNode[];
  /** How many children the parent has in total, across all pages. */
  total: number;
  more: GraphNode | null;
}

export class GraphRequestError extends Error {
  constructor(
    public readonly code: 'bad_parent' | 'origin_required' | 'bad_group',
    message: string,
  ) {
    super(message);
    this.name = 'GraphRequestError';
  }
}

export function parseGraphGroup(value: string | null | undefined): GraphGroup {
  return GRAPH_GROUPS.find((g) => g === value) ?? 'skill';
}

type BucketGroup = Exclude<GraphGroup, 'company'>;

interface GroupRef {
  group: BucketGroup;
  key: string;
}

export type ParsedNodeId =
  | { kind: 'root' }
  | { kind: 'group'; ref: GroupRef }
  | { kind: 'company'; slug: string; ref: GroupRef | null };

export function groupNodeId(group: BucketGroup, key: string): string {
  return `g:${group}:${key}`;
}

export function companyNodeId(slug: string, parentGroupId: string | null): string {
  return parentGroupId ? `c:${slug}@${parentGroupId}` : `c:${slug}`;
}

function parseGroupId(id: string): GroupRef | null {
  const match = id.match(/^g:(skill|salary|distance):([\s\S]{0,80})$/);
  if (!match) return null;
  return { group: match[1] as BucketGroup, key: match[2] ?? '' };
}

export function parseNodeId(id: string | null | undefined): ParsedNodeId | null {
  if (!id || id === ROOT_ID) return { kind: 'root' };
  if (id.startsWith('g:')) {
    const ref = parseGroupId(id);
    return ref ? { kind: 'group', ref } : null;
  }
  if (id.startsWith('c:')) {
    const rest = id.slice(2);
    const at = rest.indexOf('@');
    const slug = at === -1 ? rest : rest.slice(0, at);
    if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
    if (at === -1) return { kind: 'company', slug, ref: null };
    const ref = parseGroupId(rest.slice(at + 1));
    return ref ? { kind: 'company', slug, ref } : null;
  }
  return null;
}

// --- salary bands -------------------------------------------------------------------------

interface SalaryBands {
  currency: string;
  /** Upper bounds of every band but the last, in `currency` per year. */
  bounds: number[];
  labels: string[];
}

/** INR bands in lakhs per year by default; round thousands for any other currency. */
export function salaryBands(currency: string | undefined): SalaryBands {
  const code = currency && usdPerUnit()[currency] ? currency : 'INR';
  if (code === 'INR') {
    return {
      currency: code,
      bounds: [1_000_000, 2_000_000, 4_000_000, 7_000_000],
      labels: [
        'Under ₹10 LPA',
        '₹10 to 20 LPA',
        '₹20 to 40 LPA',
        '₹40 to 70 LPA',
        '₹70 LPA and up',
      ],
    };
  }
  const symbol = { USD: '$', EUR: '€', GBP: '£' }[code] ?? `${code} `;
  return {
    currency: code,
    bounds: [50_000, 100_000, 150_000, 200_000],
    labels: [
      `Under ${symbol}50k`,
      `${symbol}50k to ${symbol}100k`,
      `${symbol}100k to ${symbol}150k`,
      `${symbol}150k to ${symbol}200k`,
      `${symbol}200k and up`,
    ],
  };
}

const NO_SALARY = 'none';

function salaryKeys(bands: SalaryBands): string[] {
  return [...bands.labels.map((_, i) => `b${i}`), NO_SALARY];
}

function salaryLabel(bands: SalaryBands, key: string): string {
  if (key === NO_SALARY) return 'Salary not listed';
  return bands.labels[Number(key.slice(1))] ?? key;
}

function salaryBandSql(bands: SalaryBands): SQL {
  const rate = usdPerUnit()[bands.currency] ?? 1;
  const usd = salaryUsdSql();
  const cases = bands.bounds.map(
    (bound, i) => sql`when ${usd} < ${bound * rate}::numeric then ${`b${i}`}`,
  );
  return sql`(case when ${usd} is null then ${NO_SALARY}
    ${sql.join(cases, sql` `)}
    else ${`b${bands.bounds.length}`} end)`;
}

// --- distance rings -----------------------------------------------------------------------

const RINGS: { key: string; label: string; maxMeters: number | null }[] = [
  { key: '10', label: 'Within 10 km', maxMeters: 10_000 },
  { key: '25', label: '10 to 25 km', maxMeters: 25_000 },
  { key: '50', label: '25 to 50 km', maxMeters: 50_000 },
  { key: '100', label: '50 to 100 km', maxMeters: 100_000 },
  { key: 'far', label: 'Over 100 km', maxMeters: null },
  { key: 'remote', label: 'Remote, no office', maxMeters: null },
  { key: 'unknown', label: 'Location not given', maxMeters: null },
];

/** Same origin rule as the search: the chosen city, else the visitor's position. */
function originSql(f: JobFilters): SQL | null {
  if (f.city) return sql`(select point from cities where id = ${f.city})`;
  if (f.near) return sql`ST_SetSRID(ST_MakePoint(${f.near.lon}, ${f.near.lat}), 4326)::geography`;
  return null;
}

export function hasOrigin(f: JobFilters): boolean {
  return f.city !== undefined || f.near !== undefined;
}

/** Metres from the origin to the job's nearest geocoded location; null when it has none. */
function distanceSql(origin: SQL): SQL {
  return sql`(select min(ST_Distance(l.point, ${origin}))
    from job_locations l where l.job_id = j.id and l.point is not null)`;
}

function ringSql(origin: SQL): SQL {
  const d = distanceSql(origin);
  return sql`(case
    when ${d} is null and j.remote_scope in ('worldwide', 'region', 'country') then 'remote'
    when ${d} is null then 'unknown'
    when ${d} <= 10000 then '10'
    when ${d} <= 25000 then '25'
    when ${d} <= 50000 then '50'
    when ${d} <= 100000 then '100'
    else 'far' end)`;
}

// --- shared pieces ------------------------------------------------------------------------

const FROM = sql`from jobs j
  join companies c on c.id = j.company_id
  join sources s on s.id = j.source_id`;

const NO_SKILL_LABEL = 'No skills listed';

function requireOrigin(f: JobFilters): SQL {
  const origin = originSql(f);
  if (!origin) {
    throw new GraphRequestError('origin_required', 'Distance grouping needs a city or a position.');
  }
  return origin;
}

/** The extra WHERE condition that narrows the search to one group node. */
function groupPredicate(ref: GroupRef, f: JobFilters): SQL {
  if (ref.group === 'skill') {
    return ref.key === ''
      ? sql`cardinality(j.tech_tags) = 0`
      : sql`${ref.key} = any(j.tech_tags)`;
  }
  if (ref.group === 'salary') {
    const bands = salaryBands(f.currency);
    if (!salaryKeys(bands).includes(ref.key)) {
      throw new GraphRequestError('bad_parent', 'Unknown salary band.');
    }
    return sql`${salaryBandSql(bands)} = ${ref.key}`;
  }
  if (!RINGS.some((r) => r.key === ref.key)) {
    throw new GraphRequestError('bad_parent', 'Unknown distance ring.');
  }
  return sql`${ringSql(requireOrigin(f))} = ${ref.key}`;
}

function moreNode(
  parent: string,
  nextOffset: number,
  remaining: number,
  one: string,
  many: string,
): GraphNode {
  return {
    id: `more:${nextOffset}@${parent}`,
    kind: 'more',
    label: `Show ${remaining} more ${remaining === 1 ? one : many}`,
    sub: null,
    count: remaining,
    offset: nextOffset,
  };
}

function level(
  parent: string,
  children: GraphNode[],
  total: number,
  offset: number,
  one: string,
  many: string,
): GraphLevel {
  const shown = offset + children.length;
  const remaining = Math.max(0, total - shown);
  return {
    parent,
    children,
    total,
    more: remaining > 0 && children.length > 0 ? moreNode(parent, shown, remaining, one, many) : null,
  };
}

function where(f: JobFilters, extra: SQL[] = []): SQL {
  return sql.join([...jobConditions(f), ...extra], sql` and `);
}

// --- the three kinds of level -------------------------------------------------------------

async function skillGroups(db: Db, f: JobFilters, offset: number): Promise<GraphLevel> {
  // A job with several skills sits under each of them; a job with none gets its own bucket,
  // so no job disappears from the tree.
  const rows = await db.execute<{ key: string; n: number; total: number }>(sql`
    select t as "key", count(*)::int as "n", (count(*) over ())::int as "total"
    ${FROM}
    cross join lateral unnest(
      case when cardinality(j.tech_tags) = 0 then array['']::text[] else j.tech_tags end) t
    where ${where(f)}
    group by t
    order by count(*) desc, t
    limit ${GRAPH_PAGE} offset ${offset}`);
  const children = rows.map<GraphNode>((r) => ({
    id: groupNodeId('skill', r.key),
    kind: 'skill',
    label: r.key === '' ? NO_SKILL_LABEL : r.key,
    sub: plural(r.n, 'job'),
    count: r.n,
  }));
  return level(ROOT_ID, children, rows[0]?.total ?? 0, offset, 'skill', 'skills');
}

async function bucketGroups(
  db: Db,
  f: JobFilters,
  group: 'salary' | 'distance',
): Promise<GraphLevel> {
  const bands = salaryBands(f.currency);
  const bucket = group === 'salary' ? salaryBandSql(bands) : ringSql(requireOrigin(f));
  const rows = await db.execute<{ key: string; n: number }>(sql`
    select x.b as "key", count(*)::int as "n"
    from (select ${bucket} as b ${FROM} where ${where(f)}) x
    group by x.b`);
  const counts = new Map(rows.map((r) => [r.key, r.n]));
  const order =
    group === 'salary'
      ? salaryKeys(bands).map((key) => ({ key, label: salaryLabel(bands, key) }))
      : RINGS.map((r) => ({ key: r.key, label: r.label }));
  const children = order
    .filter((o) => (counts.get(o.key) ?? 0) > 0)
    .map<GraphNode>((o) => ({
      id: groupNodeId(group, o.key),
      kind: group,
      label: o.label,
      sub: plural(counts.get(o.key) ?? 0, 'job'),
      count: counts.get(o.key) ?? 0,
    }));
  return { parent: ROOT_ID, children, total: children.length, more: null };
}

async function companies(
  db: Db,
  f: JobFilters,
  parent: string,
  ref: GroupRef | null,
  offset: number,
): Promise<GraphLevel> {
  const origin = originSql(f);
  const nearest = origin ? sql`min(${distanceSql(origin)})` : sql`null::float8`;
  const rows = await db.execute<{
    slug: string;
    name: string;
    n: number;
    total: number;
    meters: number | null;
  }>(sql`
    select c.slug as "slug", c.name as "name", count(*)::int as "n",
      (count(*) over ())::int as "total", ${nearest}::float8 as "meters"
    ${FROM}
    where ${where(f, ref ? [groupPredicate(ref, f)] : [])}
    group by c.id, c.slug, c.name
    order by count(*) desc, lower(c.name), c.id
    limit ${GRAPH_PAGE} offset ${offset}`);
  const parentGroupId = ref ? groupNodeId(ref.group, ref.key) : null;
  const children = rows.map<GraphNode>((r) => {
    const roles = plural(r.n, 'role');
    const km = r.meters === null ? null : Math.round(r.meters / 1000);
    return {
      id: companyNodeId(r.slug, parentGroupId),
      kind: 'company',
      label: r.name,
      sub: km === null ? roles : `${roles}, ${km < 1 ? 'under 1' : km} km away`,
      count: r.n,
    };
  });
  return level(parent, children, rows[0]?.total ?? 0, offset, 'company', 'companies');
}

async function jobsOfCompany(
  db: Db,
  f: JobFilters,
  parent: string,
  slug: string,
  ref: GroupRef | null,
  offset: number,
): Promise<GraphLevel> {
  const extra = [sql`c.slug = ${slug}`];
  if (ref) extra.push(groupPredicate(ref, f));
  const rows = await db.execute<{
    publicId: string;
    title: string;
    companySlug: string;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryCurrency: string | null;
    salaryPeriod: string | null;
    remoteScope: string;
    total: number;
  }>(sql`
    select j.public_id as "publicId", j.title as "title", c.slug as "companySlug",
      j.salary_min::float8 as "salaryMin", j.salary_max::float8 as "salaryMax",
      j.salary_currency as "salaryCurrency", j.salary_period as "salaryPeriod",
      j.remote_scope as "remoteScope", (count(*) over ())::int as "total"
    ${FROM}
    where ${where(f, extra)}
    order by coalesce(j.posted_at, j.first_seen_at) desc, j.id desc
    limit ${GRAPH_PAGE} offset ${offset}`);
  const children = rows.map<GraphNode>((r) => {
    const mode = remoteWord(r.remoteScope);
    const salary = salaryShort(r);
    return {
      id: `j:${r.publicId}@${parent}`,
      kind: 'job',
      label: r.title,
      sub: mode ? `${salary}, ${mode}` : salary,
      count: null,
      publicId: r.publicId,
      href: jobPath(r),
    };
  });
  return level(parent, children, rows[0]?.total ?? 0, offset, 'job', 'jobs');
}

export interface GraphQuery {
  group: GraphGroup;
  /** Node id whose children are wanted. Missing or "root" means the first level. */
  parent?: string | null;
  offset?: number;
}

/** One level of children for a node, at most GRAPH_PAGE of them plus a "more" node. */
export async function getGraphLevel(db: Db, f: JobFilters, query: GraphQuery): Promise<GraphLevel> {
  const offset = Math.max(0, Math.min(query.offset ?? 0, 5000));
  const parsed = parseNodeId(query.parent);
  if (!parsed) throw new GraphRequestError('bad_parent', 'Unknown parent node.');

  if (parsed.kind === 'root') {
    switch (query.group) {
      case 'skill':
        return skillGroups(db, f, offset);
      case 'company':
        return companies(db, f, ROOT_ID, null, offset);
      case 'salary':
      case 'distance':
        return bucketGroups(db, f, query.group);
    }
  }
  if (parsed.kind === 'group') {
    return companies(db, f, groupNodeId(parsed.ref.group, parsed.ref.key), parsed.ref, offset);
  }
  const parentGroupId = parsed.ref ? groupNodeId(parsed.ref.group, parsed.ref.key) : null;
  return jobsOfCompany(
    db,
    f,
    companyNodeId(parsed.slug, parentGroupId),
    parsed.slug,
    parsed.ref,
    offset,
  );
}

export interface GraphRoot {
  id: string;
  label: string;
  sub: string | null;
  count: number;
}

/** The search node on the left of the tree. */
export async function getGraphRoot(
  db: Db,
  f: JobFilters,
  cityName: string | null,
): Promise<GraphRoot> {
  const count = await countJobs(db, f);
  const where: string[] = [];
  if (cityName) where.push(cityName);
  else if (f.near) where.push('Near you');
  if (f.km && hasOrigin(f)) where.push(`within ${f.km} km`);
  return {
    id: ROOT_ID,
    label: f.q ? f.q.charAt(0).toUpperCase() + f.q.slice(1) : 'All jobs',
    sub: where.length > 0 ? where.join(', ') : null,
    count,
  };
}
