import type { Metadata } from 'next';
import { getDb } from '@branchroles/db';
import { ProfileForm } from '@/components/ProfileForm';
import { removeExtraFactAction } from '@/lib/actions/profile';
import { requireSession } from '@/lib/auth';
import { SALARY_CURRENCIES } from '@/lib/filters';
import { formatDate } from '@/lib/format';
import { profileToFormValues } from '@/lib/profile-form';
import { getCitiesByIds, getProfile } from '@/lib/queries/profile';

export const metadata: Metadata = { title: 'Profile' };

export default async function ProfilePage() {
  await requireSession('/profile');
  const db = getDb();
  const stored = await getProfile(db);
  const initial = profileToFormValues(stored?.data ?? null);
  const cities = await getCitiesByIds(db, initial.cityIds);
  const facts = stored?.data?.profile.extraFacts ?? [];
  const currencies = [...new Set([...SALARY_CURRENCIES, initial.salaryCurrency])];

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-[960px] flex-1 flex-col gap-5 px-4 pb-10 pt-5 md:px-6"
    >
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-[26px] font-semibold leading-tight">Profile</h1>
        <p className="text-[15px] text-ink-3">
          The facts the apply agent may use. It never states anything that is not written here.
          {stored?.updatedAt ? ` Last saved ${formatDate(stored.updatedAt)}.` : ''}
        </p>
      </div>

      {stored && !stored.data ? (
        <p role="alert" className="rounded-card bg-danger-soft px-4 py-3 text-[15px] text-danger">
          The stored profile does not match the current format, so the form starts empty. Saving
          replaces it.
        </p>
      ) : null}

      <ProfileForm
        initial={initial}
        cities={cities}
        hasResume={Boolean(stored?.resumePath)}
        currencies={currencies}
      />

      <section aria-labelledby="facts-title" className="card flex flex-col gap-3 p-5">
        <h2 id="facts-title" className="text-[17px] font-semibold">
          Answers you gave the agent
        </h2>
        <p className="text-sm text-muted">
          Questions from application forms that the profile could not answer. They are reused the
          next time the same thing is asked.
        </p>
        {facts.length === 0 ? (
          <p className="text-[15px] text-ink-3">
            None yet. They appear after you answer one in the queue.
          </p>
        ) : (
          <ul className="flex flex-col">
            {facts.map((fact, index) => (
              <li
                key={`${index}-${fact.question}`}
                className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3 first:border-t-0"
              >
                <div className="min-w-0 flex-[1_1_320px]">
                  <p className="text-[15px] font-semibold">{fact.question}</p>
                  <p className="whitespace-pre-line text-[15px] text-ink-2">{fact.answer}</p>
                </div>
                <form action={removeExtraFactAction}>
                  <input type="hidden" name="index" value={index} />
                  <input type="hidden" name="question" value={fact.question} />
                  <button
                    type="submit"
                    className="btn btn-danger text-sm"
                    aria-label={`Remove the answer to: ${fact.question}`}
                  >
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
