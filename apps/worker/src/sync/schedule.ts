// When a source is fetched next, and when a struggling one is demoted.
// Rules from docs/GUIDE.md "Fetch and sync pipeline".

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Sources that changed in the last three days are fetched every 6 hours; quiet ones every 24. */
export const ACTIVE_INTERVAL_MS = 6 * HOUR;
export const QUIET_INTERVAL_MS = 24 * HOUR;
export const RECENT_CHANGE_WINDOW_MS = 3 * DAY;

/** Three failures in a row sets status `failing` and fetches daily. */
export const FAILING_AFTER = 3;
export const FAILING_INTERVAL_MS = DAY;

/** Fourteen days of 404 sets `dead` and queues the company for re-detection. */
export const DEAD_AFTER_404_MS = 14 * DAY;

/** A source with this many open jobs that suddenly returns none is suspicious. */
export const EMPTY_GUARD_MIN_OPEN = 20;
/** ...and its jobs are closed only after this many empty runs in a row. */
export const EMPTY_RUNS_TO_CLOSE = 2;

export function nextFetchAfterSuccess(now: Date, lastChangedAt: Date | null): Date {
  const recentlyChanged =
    lastChangedAt !== null && now.getTime() - lastChangedAt.getTime() <= RECENT_CHANGE_WINDOW_MS;
  return new Date(now.getTime() + (recentlyChanged ? ACTIVE_INTERVAL_MS : QUIET_INTERVAL_MS));
}

export function nextFetchAfterFailure(now: Date, consecutiveFailures: number): Date {
  const interval = consecutiveFailures >= FAILING_AFTER ? FAILING_INTERVAL_MS : ACTIVE_INTERVAL_MS;
  return new Date(now.getTime() + interval);
}

export function statusAfterFailure(consecutiveFailures: number): 'active' | 'failing' {
  return consecutiveFailures >= FAILING_AFTER ? 'failing' : 'active';
}

export function isDeadAfter404(now: Date, first404At: Date): boolean {
  return now.getTime() - first404At.getTime() >= DEAD_AFTER_404_MS;
}
