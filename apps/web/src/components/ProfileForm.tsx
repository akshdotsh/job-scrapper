'use client';

import { useActionState, useState, type ReactNode } from 'react';
import { saveProfileAction, type ProfileActionState } from '@/lib/actions/profile';
import type { ProfileFormValues } from '@/lib/profile-form';
import { CitySearch, type CityOption } from './CitySearch';
import { CloseIcon } from './icons';

interface ProfileFormProps {
  initial: ProfileFormValues;
  /** Names for the city ids already in the target rules. */
  cities: CityOption[];
  hasResume: boolean;
  currencies: string[];
}

const IDLE: ProfileActionState = { status: 'idle', message: null, errors: {}, values: null };

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="card flex min-w-0 flex-col gap-4 p-5">
      <legend className="float-left w-full text-[17px] font-semibold">{title}</legend>
      {hint ? <p className="-mt-2 text-sm text-muted">{hint}</p> : null}
      {children}
    </fieldset>
  );
}

export function ProfileForm({ initial, cities, hasResume, currencies }: ProfileFormProps) {
  const [state, formAction, pending] = useActionState(saveProfileAction, IDLE);
  // React resets uncontrolled fields after an action; defaults follow what was last submitted.
  const values = state.values ?? initial;
  const errors = state.errors;

  const [projects, setProjects] = useState(
    initial.projects.length > 0 ? initial.projects : [{ name: '', summary: '', url: '' }],
  );
  const [chosenCities, setChosenCities] = useState<CityOption[]>(cities);

  const setProject = (index: number, key: 'name' | 'summary' | 'url', value: string) =>
    setProjects((list) => list.map((p, i) => (i === index ? { ...p, [key]: value } : p)));

  const field = (
    name: keyof ProfileFormValues & string,
    label: string,
    options: {
      errorPath?: string;
      type?: string;
      hint?: string;
      required?: boolean;
      placeholder?: string;
      autoComplete?: string;
      rows?: number;
    } = {},
  ) => {
    const error = options.errorPath ? errors[options.errorPath] : undefined;
    const id = `profile-${name}`;
    const describedBy =
      [options.hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') ||
      undefined;
    const common = {
      id,
      name,
      defaultValue: String(values[name] ?? ''),
      'aria-invalid': error ? true : undefined,
      'aria-describedby': describedBy,
      placeholder: options.placeholder,
      className: `field ${error ? '!border-danger' : ''}`,
    };
    return (
      <div className="min-w-0">
        <label htmlFor={id} className="field-label">
          {label}
          {options.required ? ' (required)' : ''}
        </label>
        {options.rows ? (
          <textarea {...common} rows={options.rows} />
        ) : (
          <input
            {...common}
            type={options.type ?? 'text'}
            required={options.required}
            autoComplete={options.autoComplete ?? 'off'}
          />
        )}
        {options.hint ? (
          <p id={`${id}-hint`} className="mt-1 text-[13px] text-muted">
            {options.hint}
          </p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="mt-1 text-[13px] font-medium text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  const errorCount = Object.keys(errors).length;

  return (
    <form action={formAction} className="flex flex-col gap-5">
      {state.message ? (
        <div
          role={state.status === 'error' ? 'alert' : 'status'}
          className={`rounded-card px-4 py-3 text-[15px] font-medium ${
            state.status === 'error'
              ? 'bg-danger-soft text-danger'
              : 'bg-accent-soft text-accent-dark'
          }`}
        >
          <p>{state.message}</p>
          {state.status === 'error' && errorCount > 0 ? (
            <ul className="mt-1 list-disc pl-5 font-normal">
              {Object.entries(errors).map(([path, message]) => (
                <li key={path}>
                  {path}: {message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <Section title="About you" hint="The agent may state only what is written here.">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {field('fullName', 'Full name', {
            errorPath: 'profile.fullName',
            required: true,
            autoComplete: 'name',
          })}
          {field('email', 'Email', {
            errorPath: 'profile.email',
            type: 'email',
            required: true,
            autoComplete: 'email',
          })}
          {field('phone', 'Phone', { type: 'tel', autoComplete: 'tel' })}
          {field('yearsOfExperience', 'Years of experience', {
            errorPath: 'profile.yearsOfExperience',
            type: 'number',
            required: true,
          })}
        </div>
        {field('headline', 'Headline', { placeholder: 'Backend engineer, payments and data' })}
        {field('skills', 'Skills', {
          errorPath: 'profile.skills',
          rows: 3,
          hint: 'Separate with commas or new lines.',
        })}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {field('locations', 'Locations', {
            rows: 3,
            hint: 'Where you are and where you would work. One per line.',
          })}
          {field('country', 'Country you live in', {
            errorPath: 'profile.country',
            placeholder: 'IN',
            hint: 'Two-letter code, for example IN.',
          })}
          {field('noticePeriod', 'Notice period')}
          {field('workAuthorisation', 'Work authorisation')}
          {field('currentSalary', 'Current salary')}
          {field('expectedSalary', 'Expected salary')}
        </div>
      </Section>

      <Section title="Projects" hint="What you did and the result, with numbers.">
        <ul className="flex flex-col gap-4">
          {projects.map((project, index) => {
            const nameError = errors[`profile.projects.${index}.name`];
            const summaryError = errors[`profile.projects.${index}.summary`];
            return (
              <li key={index} className="flex flex-col gap-3 rounded-lg border border-line p-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label htmlFor={`project-name-${index}`} className="field-label">
                      Project {index + 1} name
                    </label>
                    <input
                      id={`project-name-${index}`}
                      name="project_name"
                      type="text"
                      value={project.name}
                      onChange={(event) => setProject(index, 'name', event.target.value)}
                      aria-invalid={nameError ? true : undefined}
                      className={`field ${nameError ? '!border-danger' : ''}`}
                    />
                    {nameError ? (
                      <p className="mt-1 text-[13px] font-medium text-danger">
                        Give the project a name.
                      </p>
                    ) : null}
                  </div>
                  <div>
                    <label htmlFor={`project-url-${index}`} className="field-label">
                      Link
                    </label>
                    <input
                      id={`project-url-${index}`}
                      name="project_url"
                      type="text"
                      value={project.url}
                      onChange={(event) => setProject(index, 'url', event.target.value)}
                      className="field"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor={`project-summary-${index}`} className="field-label">
                    Summary
                  </label>
                  <textarea
                    id={`project-summary-${index}`}
                    name="project_summary"
                    rows={3}
                    value={project.summary}
                    onChange={(event) => setProject(index, 'summary', event.target.value)}
                    aria-invalid={summaryError ? true : undefined}
                    className={`field ${summaryError ? '!border-danger' : ''}`}
                  />
                  {summaryError ? (
                    <p className="mt-1 text-[13px] font-medium text-danger">
                      Say what you did and the result.
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setProjects((list) => list.filter((_, i) => i !== index))}
                  className="btn btn-plain self-start text-sm"
                >
                  Remove project {index + 1}
                </button>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          onClick={() => setProjects((list) => [...list, { name: '', summary: '', url: '' }])}
          className="btn btn-outline self-start"
        >
          Add a project
        </button>
      </Section>

      <Section title="Links">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {field('linkedin', 'LinkedIn')}
          {field('github', 'GitHub')}
          {field('portfolio', 'Portfolio')}
        </div>
        {field('otherLinks', 'Other links', { rows: 2, hint: 'One per line.' })}
      </Section>

      <Section title="Target rules" hint="The agent only acts on jobs that pass these.">
        {field('roles', 'Roles', {
          rows: 2,
          hint: 'Words a job title must contain at least one of. Empty means any role.',
          placeholder: 'backend engineer, platform engineer',
        })}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {field('minSalary', 'Minimum salary a year', {
            errorPath: 'targets.minSalary',
            type: 'number',
            hint: 'Jobs that state no salary still pass.',
          })}
          <div>
            <label htmlFor="profile-salaryCurrency" className="field-label">
              Salary currency
            </label>
            <select
              id="profile-salaryCurrency"
              name="salaryCurrency"
              defaultValue={values.salaryCurrency}
              className="field"
            >
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="profile-remote" className="field-label">
              Remote preference
            </label>
            <select
              id="profile-remote"
              name="remote"
              defaultValue={values.remote}
              className="field"
            >
              <option value="any">Remote or office</option>
              <option value="remote">Remote only</option>
              <option value="onsite">Office or hybrid near my cities</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="field-label !mb-0">Cities</span>
          {chosenCities.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {chosenCities.map((city) => (
                <li key={city.id}>
                  <input type="hidden" name="cityId" value={city.id} />
                  <button
                    type="button"
                    onClick={() => setChosenCities((list) => list.filter((c) => c.id !== city.id))}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-accent-dark bg-accent-dark px-3.5 text-sm font-semibold text-white"
                  >
                    {city.name}, {city.country}
                    <CloseIcon size={14} />
                    <span className="sr-only">Remove</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No cities chosen.</p>
          )}
          <div className="max-w-[420px]">
            <CitySearch
              inputId="profile-city"
              label="Add a city"
              renderResult={(option, clear) => (
                <button
                  type="button"
                  onClick={() => {
                    setChosenCities((list) =>
                      list.some((c) => c.id === option.id) ? list : [...list, option],
                    );
                    clear();
                  }}
                  className="flex min-h-11 w-full items-center rounded-lg px-2.5 text-left text-[15px] hover:bg-chip"
                >
                  {option.name}
                  <span className="text-muted">
                    {option.admin1 ? `, ${option.admin1}` : ''}, {option.country}
                  </span>
                </button>
              )}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {field('distanceKm', 'Distance from those cities, km', {
            errorPath: 'targets.distanceKm',
            type: 'number',
          })}
          {field('avoidCompanies', 'Companies to avoid', { rows: 3, hint: 'One per line.' })}
        </div>
      </Section>

      <Section
        title="Sample emails"
        hint="Up to three emails you have written and liked. They set the voice of the drafts."
      >
        {[0, 1, 2].map((index) => (
          <div key={index}>
            <label htmlFor={`sample-${index}`} className="field-label">
              Sample email {index + 1}
            </label>
            <textarea
              id={`sample-${index}`}
              name="sampleEmail"
              rows={5}
              defaultValue={values.sampleEmails[index] ?? ''}
              className="field"
            />
          </div>
        ))}
      </Section>

      <Section title="Resume">
        <div>
          <label htmlFor="profile-resume" className="field-label">
            Resume PDF, 5 MB at most
          </label>
          <input
            id="profile-resume"
            name="resume"
            type="file"
            accept="application/pdf"
            aria-invalid={errors.resume ? true : undefined}
            aria-describedby="profile-resume-note"
            className="field file:mr-3 file:rounded-full file:border-0 file:bg-chip file:px-3 file:py-1.5 file:text-sm file:font-semibold"
          />
          <p id="profile-resume-note" className="mt-1 text-[13px] text-muted">
            {hasResume
              ? 'A resume is on file. Choose a file only to replace it.'
              : 'No resume on file yet.'}
          </p>
          {errors.resume ? (
            <p role="alert" className="mt-1 text-[13px] font-medium text-danger">
              {errors.resume}
            </p>
          ) : null}
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="btn btn-primary !px-8 !text-base">
          {pending ? 'Saving' : 'Save profile'}
        </button>
        {state.status === 'saved' && !pending ? (
          <span role="status" className="text-sm font-medium text-accent-dark">
            Saved.
          </span>
        ) : null}
      </div>
    </form>
  );
}
