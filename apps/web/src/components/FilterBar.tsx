'use client';

import Form from 'next/form';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { PillModel, PillOption } from '@/lib/filters';
import { pillUrl, type Params } from '@/lib/urls';
import { CitySearch, type CityOption } from './CitySearch';
import { ChevronDown, LocateIcon } from './icons';
import { useDismiss } from './use-dismiss';

export interface SelectOption {
  value: string;
  label: string;
}

export interface FilterBarProps {
  basePath: string;
  /** The active filters as URL params (no page, no selected job). */
  params: Params;
  pills: Record<PillModel['id'], PillModel>;
  city: CityOption | null;
  salary: {
    label: string | null;
    min: string;
    currency: string;
    currencies: string[];
    presets: PillOption[];
    clearHref: string;
  };
  more: {
    count: number;
    categories: SelectOption[];
    providers: SelectOption[];
    countries: SelectOption[];
    clearHref: string;
  };
  resetHref: string;
}

type MenuId = PillModel['id'] | 'city' | 'salary' | 'more';

const MENU_WIDTH: Record<MenuId, number> = {
  posted: 240,
  level: 240,
  exp: 240,
  remote: 240,
  km: 280,
  city: 320,
  salary: 320,
  more: 380,
};

const PILL =
  'flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold';
const PILL_ON = 'border-accent-dark bg-accent-dark text-white';
const PILL_OFF = 'border-pill-line bg-white text-ink hover:bg-chip';
const OPTION =
  'flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[15px] text-ink hover:bg-chip';

function Radio({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`box-border h-4 w-4 shrink-0 rounded-full ${
        on ? 'border-[5px] border-accent-dark' : 'border-2 border-gray-500'
      }`}
    />
  );
}

function OptionLink({ option, onPick }: { option: PillOption; onPick: () => void }) {
  return (
    <Link
      href={option.href}
      scroll={false}
      onClick={onPick}
      aria-current={option.selected ? 'true' : undefined}
      className={`${OPTION} ${option.selected ? 'bg-chip font-semibold' : ''}`}
    >
      <Radio on={option.selected} />
      {option.label}
    </Link>
  );
}

function MenuTitle({ children }: { children: ReactNode }) {
  return <span className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted">{children}</span>;
}

/** Hidden inputs that carry the other filters through a GET form. */
function KeepParams({ params, except }: { params: Params; except: string[] }) {
  return (
    <>
      {Object.entries(params)
        .filter(([key]) => !except.includes(key))
        .map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
    </>
  );
}

export function FilterBar(props: FilterBarProps) {
  const { basePath, params, pills, city, salary, more, resetHref } = props;
  const router = useRouter();
  const [open, setOpen] = useState<MenuId | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(
    null,
  );
  const [geoError, setGeoError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<MenuId, HTMLButtonElement>());

  const close = useCallback(
    (returnFocus: boolean) => {
      if (returnFocus && open) buttons.current.get(open)?.focus();
      setOpen(null);
    },
    [open],
  );
  useDismiss(open !== null, wrap, close);

  // A new URL means a choice was made: the bar outlives the navigation, so shut the menu.
  const paramsKey = JSON.stringify(params);
  useEffect(() => setOpen(null), [paramsKey]);

  // Place the menu under its pill. It lives outside the scrolling pill row, so the row's
  // overflow on phones cannot clip it.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = buttons.current.get(open);
      const box = wrap.current;
      if (!button || !box) return;
      const b = button.getBoundingClientRect();
      const c = box.getBoundingClientRect();
      const gutter = 16;
      const width = Math.min(MENU_WIDTH[open], c.width - gutter * 2);
      const left = Math.max(gutter, Math.min(b.left - c.left, c.width - width - gutter));
      setPosition({ left, top: b.bottom - c.top + 6, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  // Move focus into the menu when it opens: the chosen option, else the first control.
  useEffect(() => {
    if (!open || !position) return;
    const root = menu.current;
    if (!root || root.contains(document.activeElement)) return;
    const target =
      root.querySelector<HTMLElement>('[data-autofocus]') ??
      root.querySelector<HTMLElement>('[aria-current="true"]') ??
      root.querySelector<HTMLElement>('a, button, input, select');
    target?.focus({ preventScroll: true });
  }, [open, position]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const active = document.activeElement;
    // Arrow keys belong to the control itself in selects and number fields.
    if (active instanceof HTMLSelectElement) return;
    if (active instanceof HTMLInputElement && active.type === 'number') return;
    const items = [
      ...(menu.current?.querySelectorAll<HTMLElement>(
        'a, button:not(:disabled), input:not([type="hidden"]), select',
      ) ?? []),
    ];
    const index = items.findIndex((item) => item === active);
    if (index === -1) return;
    const next = items[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && !event.currentTarget.contains(next)) setOpen(null);
  };

  const useMyLocation = () => {
    if (!('geolocation' in navigator)) {
      setGeoError('This browser cannot share a location. Choose a city instead.');
      return;
    }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (found) => {
        setLocating(false);
        // Three decimals is about 100 metres: plenty for a distance filter, and the
        // position ends up in a shareable URL.
        const near = `${found.coords.latitude.toFixed(3)},${found.coords.longitude.toFixed(3)}`;
        router.push(pillUrl(basePath, params, { near, city: null, km: params.km ?? '25' }), {
          scroll: false,
        });
        setOpen(null);
      },
      () => {
        setLocating(false);
        setGeoError('Your location was not available. Choose a city instead.');
      },
      { timeout: 10_000, maximumAge: 600_000 },
    );
  };

  const pillButton = (id: MenuId, label: string, active: boolean) => (
    <button
      key={id}
      ref={(node) => {
        if (node) buttons.current.set(id, node);
        else buttons.current.delete(id);
      }}
      type="button"
      aria-expanded={open === id}
      aria-controls={open === id ? 'filter-menu' : undefined}
      onClick={() => setOpen((current) => (current === id ? null : id))}
      className={`${PILL} ${active ? PILL_ON : PILL_OFF}`}
    >
      {label}
      <ChevronDown />
    </button>
  );

  const hasNear = params.near !== undefined;
  const hasOrigin = city !== null || hasNear;
  const pick = () => setOpen(null);

  const choiceMenu = (pill: PillModel) => (
    <>
      <MenuTitle>{pill.name}</MenuTitle>
      {pill.options.map((option) => (
        <OptionLink key={option.label} option={option} onPick={pick} />
      ))}
    </>
  );

  let content: ReactNode = null;
  let menuLabel = '';
  if (open === 'posted' || open === 'level' || open === 'exp' || open === 'remote') {
    content = choiceMenu(pills[open]);
    menuLabel = pills[open].name;
  } else if (open === 'km') {
    menuLabel = 'Distance';
    content = (
      <>
        {choiceMenu(pills.km)}
        <div className="mt-1 flex flex-col gap-2 border-t border-line px-2.5 pb-1.5 pt-3">
          <p className="text-[13px] leading-snug text-muted">
            {city
              ? `Measured from ${city.name}. Remote jobs are kept.`
              : hasNear
                ? 'Measured from your location. Remote jobs are kept.'
                : 'Distance needs a starting point. Choose a city, or use your location.'}
          </p>
          {hasNear && !city ? (
            <Link
              href={pillUrl(basePath, params, { near: null, km: null })}
              scroll={false}
              onClick={pick}
              className="link inline-flex min-h-11 items-center text-sm"
            >
              Stop using my location
            </Link>
          ) : null}
          {!hasOrigin ? (
            <button
              type="button"
              onClick={useMyLocation}
              disabled={locating}
              className="btn btn-outline text-sm"
            >
              <LocateIcon />
              {locating ? 'Finding your location' : 'Use my location'}
            </button>
          ) : null}
          {geoError ? (
            <p role="alert" className="text-[13px] text-danger">
              {geoError}
            </p>
          ) : null}
        </div>
      </>
    );
  } else if (open === 'city') {
    menuLabel = 'City';
    content = (
      <>
        <MenuTitle>City</MenuTitle>
        <div className="px-1 pb-1">
          <CitySearch
            inputId="filter-city"
            label="Search for a city"
            autoFocus
            renderResult={(option) => (
              <Link
                href={pillUrl(basePath, params, { city: String(option.id), near: null })}
                scroll={false}
                onClick={pick}
                aria-current={city?.id === option.id ? 'true' : undefined}
                className={`${OPTION} ${city?.id === option.id ? 'bg-chip font-semibold' : ''}`}
              >
                <Radio on={city?.id === option.id} />
                <span>
                  {option.name}
                  <span className="text-muted">
                    {option.admin1 ? `, ${option.admin1}` : ''}, {option.country}
                  </span>
                </span>
              </Link>
            )}
          />
        </div>
        <Link
          href={pillUrl(basePath, params, { city: null, km: hasNear ? params.km : null })}
          scroll={false}
          onClick={pick}
          aria-current={city ? undefined : 'true'}
          className={`${OPTION} ${city ? '' : 'bg-chip font-semibold'}`}
        >
          <Radio on={!city} />
          Any city
        </Link>
        {city ? (
          <span className={`${OPTION} bg-chip font-semibold hover:bg-chip`}>
            <Radio on />
            {city.name}
          </span>
        ) : null}
      </>
    );
  } else if (open === 'salary') {
    menuLabel = 'Salary';
    content = (
      <>
        <MenuTitle>Minimum salary</MenuTitle>
        <OptionLink
          option={{ label: 'Any salary', href: salary.clearHref, selected: salary.label === null }}
          onPick={pick}
        />
        {salary.presets.map((option) => (
          <OptionLink key={option.label} option={option} onPick={pick} />
        ))}
        <Form
          action={basePath}
          scroll={false}
          className="mt-1 flex flex-col gap-2.5 border-t border-line px-2.5 pb-1.5 pt-3"
        >
          <KeepParams params={params} except={['salary_min', 'cur']} />
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="filter-salary-min" className="field-label">
                At least, a year
              </label>
              <input
                id="filter-salary-min"
                name="salary_min"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                defaultValue={salary.min}
                placeholder="2000000"
                className="field"
              />
            </div>
            <div className="w-[104px]">
              <label htmlFor="filter-salary-cur" className="field-label">
                Currency
              </label>
              <select
                id="filter-salary-cur"
                name="cur"
                defaultValue={salary.currency}
                className="field"
              >
                {salary.currencies.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button type="submit" className="btn btn-primary text-sm">
            Apply
          </button>
        </Form>
      </>
    );
  } else if (open === 'more') {
    menuLabel = 'All filters';
    content = (
      <Form action={basePath} scroll={false} className="flex flex-col gap-3 p-2.5">
        <KeepParams
          params={params}
          except={['company', 'category', 'source', 'hires_from', 'yc', 'visa', 'fresh']}
        />
        <span className="text-xs font-semibold text-muted">All filters</span>
        <div>
          <label htmlFor="filter-company" className="field-label">
            Company
          </label>
          <input
            id="filter-company"
            name="company"
            type="text"
            defaultValue={params.company ?? ''}
            placeholder="Company name"
            autoComplete="off"
            className="field"
          />
        </div>
        <div>
          <label htmlFor="filter-category" className="field-label">
            Category
          </label>
          <select
            id="filter-category"
            name="category"
            defaultValue={params.category ?? ''}
            className="field"
          >
            <option value="">Any category</option>
            {more.categories.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="filter-source" className="field-label">
            Source
          </label>
          <select
            id="filter-source"
            name="source"
            defaultValue={params.source ?? ''}
            className="field"
          >
            <option value="">Any source</option>
            {more.providers.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="filter-hires-from" className="field-label">
            Hires from country
          </label>
          <select
            id="filter-hires-from"
            name="hires_from"
            defaultValue={params.hires_from ?? ''}
            className="field"
          >
            <option value="">Any country</option>
            {more.countries.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="flex flex-col">
          <legend className="field-label">Only show</legend>
          {(
            [
              ['yc', 'YC companies only'],
              ['visa', 'Visa sponsorship offered'],
              ['fresh', 'Hide jobs open 60+ days'],
            ] as const
          ).map(([name, label]) => (
            <label key={name} className="flex min-h-11 items-center gap-2.5 text-[15px]">
              <input
                type="checkbox"
                name={name}
                value="1"
                defaultChecked={params[name] === '1'}
                className="h-5 w-5 accent-accent"
              />
              {label}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="submit" className="btn btn-primary text-sm">
            Show results
          </button>
          <Link
            href={more.clearHref}
            scroll={false}
            onClick={pick}
            className="link inline-flex min-h-11 items-center px-2 text-sm"
          >
            Clear these
          </Link>
        </div>
      </Form>
    );
  }

  return (
    <div className="relative z-20 border-b border-line bg-white">
      <div ref={wrap} onBlur={onBlur} className="relative mx-auto max-w-[1280px]">
        <div
          role="group"
          aria-label="Filters"
          className="flex items-center gap-2 overflow-x-auto px-4 py-2.5 md:flex-wrap md:overflow-visible md:px-6"
        >
          {pillButton('posted', pills.posted.label, pills.posted.active)}
          {pillButton('level', pills.level.label, pills.level.active)}
          {pillButton('exp', pills.exp.label, pills.exp.active)}
          {pillButton('remote', pills.remote.label, pills.remote.active)}
          {pillButton('city', city ? city.name : 'City', city !== null)}
          {pillButton('km', pills.km.label, pills.km.active)}
          {pillButton('salary', salary.label ?? 'Salary', salary.label !== null)}
          {pillButton(
            'more',
            more.count > 0 ? `All filters (${more.count})` : 'All filters',
            more.count > 0,
          )}
          <Link
            href={resetHref}
            scroll={false}
            className="inline-flex min-h-11 shrink-0 items-center px-2 text-sm font-semibold text-accent-dark hover:text-accent-deep"
          >
            Reset
          </Link>
        </div>
        {open && content ? (
          <div
            ref={menu}
            id="filter-menu"
            role="group"
            aria-label={menuLabel}
            onKeyDown={onMenuKeyDown}
            style={
              position
                ? { left: position.left, top: position.top, width: position.width }
                : { visibility: 'hidden', left: 0, top: 0 }
            }
            className="absolute z-30 flex max-h-[70vh] flex-col gap-0.5 overflow-y-auto rounded-card border border-line-strong bg-white p-2 shadow-[0_12px_28px_rgba(17,24,39,0.16)]"
          >
            {content}
          </div>
        ) : null}
      </div>
    </div>
  );
}
