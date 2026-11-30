// Navigation entries, shared by the server-rendered header and its client parts.
export interface NavItem {
  href: string;
  label: string;
  /** Path prefixes that mark this item as the current section. */
  match: string[];
}

export const MAIN_NAV: NavItem[] = [
  { href: '/jobs', label: 'Jobs', match: ['/jobs', '/job/'] },
  { href: '/explore', label: 'Explore graph', match: ['/explore'] },
  { href: '/companies', label: 'Companies', match: ['/companies', '/company/'] },
  { href: '/alerts', label: 'Alerts', match: ['/alerts'] },
];

export const AGENT_NAV: NavItem[] = [
  { href: '/queue', label: 'Queue', match: ['/queue'] },
  { href: '/pipeline', label: 'Pipeline', match: ['/pipeline'] },
  { href: '/profile', label: 'Profile', match: ['/profile'] },
];

export const EXTRA_NAV: NavItem[] = [
  { href: '/add-company', label: 'Add company', match: ['/add-company'] },
];
