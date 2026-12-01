import Link from 'next/link';
import { Suspense } from 'react';
import { logout } from '@/lib/actions/auth';
import { isAuthed } from '@/lib/auth';
import { AgentMenu, DesktopNavLink, HeaderSearch, MobileNav } from './nav';
import { EXTRA_NAV, MAIN_NAV } from './nav-items';

function Logo() {
  return (
    <Link
      href="/"
      className="py-2 font-display text-[20px] font-bold text-white no-underline md:text-[22px] md:text-ink"
    >
      branch<span className="md:text-accent">roles</span>
    </Link>
  );
}

/**
 * Site header. Dark on phones (Mobile artboard), white from tablet up (Search artboard).
 * Without a session it shows the logo only: the login and /bot pages use it too.
 */
export async function Header() {
  const authed = await isAuthed();
  return (
    <header className="relative z-30 border-b border-line bg-navy text-white md:bg-white md:text-ink">
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-x-6 gap-y-2.5 px-4 py-2.5 md:px-6">
        <Logo />
        {authed ? (
          <>
            <Suspense
              fallback={<div className="order-3 w-full md:order-none md:flex-[1_1_260px]" />}
            >
              <HeaderSearch />
            </Suspense>
            <nav
              aria-label="Main"
              className="ml-auto hidden flex-wrap items-center gap-x-5 gap-y-1 md:flex"
            >
              {MAIN_NAV.map((item) => (
                <DesktopNavLink key={item.href} item={item} />
              ))}
              <AgentMenu />
              {EXTRA_NAV.map((item) => (
                <DesktopNavLink key={item.href} item={item} />
              ))}
              <form action={logout}>
                <button
                  type="submit"
                  className="inline-flex min-h-11 items-center py-2.5 text-[15px] font-medium text-muted hover:text-ink"
                >
                  Log out
                </button>
              </form>
            </nav>
            <div className="ml-auto flex items-center gap-2 md:hidden">
              <Link
                href="/alerts"
                className="inline-flex min-h-11 items-center rounded-lg border border-slate-500 px-3.5 text-sm font-semibold text-white"
              >
                Alerts
              </Link>
              <MobileNav>
                <form action={logout}>
                  <button
                    type="submit"
                    className="flex min-h-11 w-full items-center rounded-lg px-2.5 text-base text-ink"
                  >
                    Log out
                  </button>
                </form>
              </MobileNav>
            </div>
          </>
        ) : null}
      </div>
    </header>
  );
}
