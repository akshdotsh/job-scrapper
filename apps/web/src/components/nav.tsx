'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, CloseIcon, MenuIcon, SearchIcon } from './icons';
import { AGENT_NAV, EXTRA_NAV, MAIN_NAV, type NavItem } from './nav-items';
import { useDismiss } from './use-dismiss';

function isCurrent(pathname: string, item: NavItem): boolean {
  return item.match.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

const DESKTOP_LINK =
  'inline-flex min-h-11 items-center border-b-2 py-2.5 text-[15px] font-medium hover:text-ink';

export function DesktopNavLink({ item }: { item: NavItem }) {
  const pathname = usePathname();
  const current = isCurrent(pathname, item);
  return (
    <Link
      href={item.href}
      aria-current={current ? 'page' : undefined}
      className={`${DESKTOP_LINK} ${current ? 'border-accent text-ink' : 'border-transparent text-muted'}`}
    >
      {item.label}
    </Link>
  );
}

/** The "Agent" group: Queue, Pipeline, Profile. */
export function AgentMenu() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = AGENT_NAV.some((item) => isCurrent(pathname, item));

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }, []);
  useDismiss(open, wrap, close);

  return (
    <div ref={wrap} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls="agent-menu"
        onClick={() => setOpen((v) => !v)}
        className={`${DESKTOP_LINK} gap-1.5 ${current ? 'border-accent text-ink' : 'border-transparent text-muted'}`}
      >
        Agent
        <ChevronDown />
      </button>
      {open ? (
        <ul
          id="agent-menu"
          className="absolute right-0 top-[50px] z-30 flex min-w-[180px] flex-col gap-0.5 rounded-card border border-line-strong bg-white p-2 shadow-[0_12px_28px_rgba(17,24,39,0.16)]"
        >
          {AGENT_NAV.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={() => setOpen(false)}
                aria-current={isCurrent(pathname, item) ? 'page' : undefined}
                className={`flex min-h-11 items-center rounded-lg px-2.5 text-[15px] text-ink hover:bg-chip ${
                  isCurrent(pathname, item) ? 'bg-chip font-semibold' : ''
                }`}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Phone navigation: one button that opens every link. `children` is the log-out form. */
export function MobileNav({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }, []);
  useDismiss(open, wrap, close);

  // The header outlives navigations, so close the panel when the page changes.
  useEffect(() => setOpen(false), [pathname]);

  const groups: { title: string | null; items: NavItem[] }[] = [
    { title: null, items: MAIN_NAV },
    { title: 'Agent', items: AGENT_NAV },
    { title: null, items: EXTRA_NAV },
  ];

  return (
    <div ref={wrap} className="md:hidden">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls="mobile-nav"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-500 px-3.5 text-sm font-semibold text-white"
      >
        {open ? <CloseIcon size={18} /> : <MenuIcon />}
        Menu
      </button>
      {open ? (
        <nav
          id="mobile-nav"
          aria-label="Main"
          className="absolute inset-x-0 top-full z-40 border-b border-line bg-white px-4 py-3 text-ink shadow-[0_12px_28px_rgba(17,24,39,0.16)]"
        >
          {groups.map((group, index) => (
            <div key={index} className={index > 0 ? 'mt-2 border-t border-line pt-2' : ''}>
              {group.title ? (
                <p className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted">{group.title}</p>
              ) : null}
              <ul>
                {group.items.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={isCurrent(pathname, item) ? 'page' : undefined}
                      className={`flex min-h-11 items-center rounded-lg px-2.5 text-base ${
                        isCurrent(pathname, item)
                          ? 'bg-accent-tint font-semibold text-accent-dark'
                          : ''
                      }`}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="mt-2 border-t border-line pt-2">{children}</div>
        </nav>
      ) : null}
    </div>
  );
}

/** Params that belong to the search itself and survive a new keyword. */
const POSITION_PARAMS = new Set(['q', 'page', 'job']);

/**
 * The header search box. On the list and graph pages it keeps the active filters and only
 * swaps the keyword; anywhere else it starts a fresh search.
 */
export function HeaderSearch() {
  const pathname = usePathname();
  const params = useSearchParams();
  const keepFilters = pathname === '/jobs' || pathname === '/explore';
  const kept = keepFilters
    ? [...params.entries()].filter(([key]) => !POSITION_PARAMS.has(key) && key !== 'group')
    : [];
  const q = keepFilters ? (params.get('q') ?? '') : '';

  return (
    <form
      action="/jobs"
      method="get"
      role="search"
      className="order-3 w-full md:order-none md:w-auto md:max-w-[420px] md:flex-[1_1_260px]"
    >
      {kept.map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <label className="flex flex-col gap-1 rounded-[10px] bg-white px-3 py-2 md:flex-row md:items-center md:gap-2 md:rounded-lg md:bg-chip md:py-0 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
        <span className="hidden text-muted md:block">
          <SearchIcon />
        </span>
        <span className="text-xs font-semibold text-slate-600 md:sr-only">Role or skill</span>
        <input
          key={`${pathname}?${q}`}
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search jobs"
          autoComplete="off"
          enterKeyHint="search"
          className="min-w-0 flex-auto border-0 bg-transparent py-1 text-base text-ink outline-none placeholder:text-slate-500 md:py-[13px] md:text-[15px]"
        />
      </label>
      <button type="submit" className="sr-only">
        Search
      </button>
    </form>
  );
}
