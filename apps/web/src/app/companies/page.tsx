import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { getDb } from '@branchroles/db';
import { LogoTile, Pagination } from '@/components/job-ui';
import { requireSession } from '@/lib/auth';
import { plural } from '@/lib/format';
import { COMPANIES_PAGE_SIZE, countCompanies, listCompanies } from '@/lib/queries/company';
import { companyPath, pillUrl } from '@/lib/urls';

export const metadata: Metadata = { title: 'Companies' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function CompaniesPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession('/companies');
  const raw = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const q = (one(raw.q) ?? '').trim().slice(0, 100);
  const yc = one(raw.yc) === '1';
  const pageNumber = Number(one(raw.page) ?? '1');
  const page = Number.isSafeInteger(pageNumber) && pageNumber > 0 ? Math.min(pageNumber, 2000) : 1;

  const db = getDb();
  const filters = { q: q || undefined, yc, page };
  const [companies, total] = await Promise.all([
    listCompanies(db, filters),
    countCompanies(db, filters),
  ]);
  const params: Record<string, string> = { ...(q ? { q } : {}), ...(yc ? { yc: '1' } : {}) };
  const pages = Math.max(1, Math.ceil(total / COMPANIES_PAGE_SIZE));

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[26px] font-semibold leading-tight">Companies</h1>
          <p className="text-sm text-muted">
            {plural(total, 'company', 'companies')}
            {q ? ` matching "${q}"` : ''}
            {yc ? ', YC only' : ''}
          </p>
        </div>
        <Link href="/add-company" className="btn btn-outline">
          Add a company
        </Link>
      </div>

      <Form action="/companies" role="search" className="card flex flex-wrap items-end gap-3 p-4">
        <div className="min-w-0 flex-[1_1_260px]">
          <label htmlFor="company-q" className="field-label">
            Company name
          </label>
          <input
            id="company-q"
            name="q"
            type="search"
            defaultValue={q}
            autoComplete="off"
            className="field"
          />
        </div>
        <label className="flex min-h-11 items-center gap-2.5 text-[15px]">
          <input
            type="checkbox"
            name="yc"
            value="1"
            defaultChecked={yc}
            className="h-5 w-5 accent-accent"
          />
          YC companies only
        </label>
        <button type="submit" className="btn btn-primary">
          Search
        </button>
        {q || yc ? (
          <Link href="/companies" className="link inline-flex min-h-11 items-center px-2 text-sm">
            Reset
          </Link>
        ) : null}
      </Form>

      {companies.length === 0 ? (
        <div className="card flex flex-col items-start gap-3 p-5">
          <h2 className="text-base font-semibold">No companies match</h2>
          <p className="text-[15px] text-ink-3">Check the spelling, or add the company yourself.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {companies.map((company) => (
            <li key={company.id}>
              <Link
                href={companyPath(company.slug)}
                className="card flex h-full items-center gap-3 p-4 text-ink hover:border-pill-line"
              >
                <LogoTile name={company.name} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold leading-[1.3]">{company.name}</span>
                    {company.ycBatch ? (
                      <span className="chip chip-yc !px-2 !py-0.5 text-xs font-semibold">
                        YC {company.ycBatch}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-sm text-muted">
                    {plural(company.openRoles, 'open role')}
                    {company.domain ? ` · ${company.domain}` : ''}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Pagination
        page={page}
        pages={pages}
        hrefFor={(p) => pillUrl('/companies', params, { page: p > 1 ? String(p) : null })}
      />
    </main>
  );
}
