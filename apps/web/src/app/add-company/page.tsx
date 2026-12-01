import type { Metadata } from 'next';
import { AddCompanyForm } from '@/components/AddCompanyForm';
import { requireSession } from '@/lib/auth';

export const metadata: Metadata = { title: 'Add a company' };

export default async function AddCompanyPage() {
  await requireSession('/add-company');
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[860px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-[26px] font-semibold leading-tight">Add a company</h1>
        <p className="text-[15px] text-ink-3">
          Give the company&apos;s name and website. The site is checked for a job board the crawler
          can read (Greenhouse, Lever, Ashby and others), and you confirm what was found.
        </p>
      </div>
      <AddCompanyForm />
    </main>
  );
}
