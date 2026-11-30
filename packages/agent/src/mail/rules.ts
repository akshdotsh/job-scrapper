// The numbers behind the sending rules (docs/GUIDE.md "Sending through an email MCP server").
// Pure functions: the checks that use them are in send.ts. These live in code on purpose;
// no prompt can change them.
import { createHash } from 'node:crypto';

export const DEFAULT_DAILY_CAP = 15;
/** MAIL_DAILY_CAP can lower or raise the cap, but never past this. */
export const HARD_DAILY_CAP = 50;
export const MIN_SPACING_SECONDS = 5 * 60;
export const MAX_SPACING_SECONDS = 12 * 60;
/** Local time of day, in minutes: 09:30 up to (not including) 17:30. */
export const WINDOW_START_MINUTES = 9 * 60 + 30;
export const WINDOW_END_MINUTES = 17 * 60 + 30;
export const FOLLOWUP_WORKING_DAYS = 5;
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

type Env = Record<string, string | undefined>;

export function dailyCap(env: Env = process.env): number {
  const raw = env.MAIL_DAILY_CAP?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_DAILY_CAP;
  return Math.min(Number(raw), HARD_DAILY_CAP);
}

/**
 * The gap required after a send: 5 to 12 minutes, random per send but derived from the send's
 * id, so checking twice gives the same answer.
 */
export function spacingSeconds(lastSendId: number): number {
  const digest = createHash('sha256').update(`spacing:${lastSendId}`).digest();
  const span = MAX_SPACING_SECONDS - MIN_SPACING_SECONDS + 1;
  return MIN_SPACING_SECONDS + (digest.readUInt32BE(0) % span);
}

// One zone per country: the main business zone where a country has several.
const COUNTRY_TIME_ZONE: Record<string, string> = {
  IN: 'Asia/Kolkata',
  US: 'America/New_York',
  CA: 'America/Toronto',
  GB: 'Europe/London',
  IE: 'Europe/Dublin',
  DE: 'Europe/Berlin',
  FR: 'Europe/Paris',
  NL: 'Europe/Amsterdam',
  BE: 'Europe/Brussels',
  ES: 'Europe/Madrid',
  PT: 'Europe/Lisbon',
  IT: 'Europe/Rome',
  CH: 'Europe/Zurich',
  AT: 'Europe/Vienna',
  SE: 'Europe/Stockholm',
  NO: 'Europe/Oslo',
  DK: 'Europe/Copenhagen',
  FI: 'Europe/Helsinki',
  PL: 'Europe/Warsaw',
  CZ: 'Europe/Prague',
  RO: 'Europe/Bucharest',
  GR: 'Europe/Athens',
  HU: 'Europe/Budapest',
  UA: 'Europe/Kyiv',
  EE: 'Europe/Tallinn',
  LT: 'Europe/Vilnius',
  LV: 'Europe/Riga',
  TR: 'Europe/Istanbul',
  IL: 'Asia/Jerusalem',
  AE: 'Asia/Dubai',
  SA: 'Asia/Riyadh',
  SG: 'Asia/Singapore',
  MY: 'Asia/Kuala_Lumpur',
  ID: 'Asia/Jakarta',
  PH: 'Asia/Manila',
  TH: 'Asia/Bangkok',
  VN: 'Asia/Ho_Chi_Minh',
  HK: 'Asia/Hong_Kong',
  CN: 'Asia/Shanghai',
  TW: 'Asia/Taipei',
  JP: 'Asia/Tokyo',
  KR: 'Asia/Seoul',
  PK: 'Asia/Karachi',
  BD: 'Asia/Dhaka',
  LK: 'Asia/Colombo',
  NP: 'Asia/Kathmandu',
  AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland',
  BR: 'America/Sao_Paulo',
  MX: 'America/Mexico_City',
  AR: 'America/Argentina/Buenos_Aires',
  CL: 'America/Santiago',
  CO: 'America/Bogota',
  ZA: 'Africa/Johannesburg',
  NG: 'Africa/Lagos',
  KE: 'Africa/Nairobi',
  EG: 'Africa/Cairo',
};

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** MAIL_DEFAULT_TZ, or Asia/Kolkata. A zone the runtime does not know is an error, not a guess. */
export function defaultTimeZone(env: Env = process.env): string {
  const zone = env.MAIL_DEFAULT_TZ?.trim();
  if (!zone) return DEFAULT_TIME_ZONE;
  if (!isTimeZone(zone)) throw new Error(`MAIL_DEFAULT_TZ is not a known IANA time zone: ${zone}`);
  return zone;
}

/** The recipient's zone from the job's countries; the default zone when none is known. */
export function recipientTimeZone(countries: readonly string[], env: Env = process.env): string {
  for (const country of countries) {
    const zone = COUNTRY_TIME_ZONE[country.toUpperCase()];
    if (zone) return zone;
  }
  return defaultTimeZone(env);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function localTime(at: Date, zone: string): { weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    weekday: WEEKDAYS.indexOf(part('weekday')),
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

const isWorkingDay = (weekday: number) => weekday >= 1 && weekday <= 5;

/** Why `at` is outside the sending window in that zone, or null when it is inside. */
export function outsideWindow(at: Date, zone: string): 'weekend' | 'outside_hours' | null {
  const { weekday, minutes } = localTime(at, zone);
  if (!isWorkingDay(weekday)) return 'weekend';
  if (minutes < WINDOW_START_MINUTES || minutes >= WINDOW_END_MINUTES) return 'outside_hours';
  return null;
}

/**
 * The moment `days` working days after `from`: whole days are stepped through and Saturdays and
 * Sundays (in `zone`) are not counted. Public holidays are not known and count as working days.
 */
export function addWorkingDays(from: Date, days: number, zone: string): Date {
  let at = from;
  let counted = 0;
  while (counted < days) {
    at = new Date(at.getTime() + 24 * 60 * 60 * 1000);
    if (isWorkingDay(localTime(at, zone).weekday)) counted += 1;
  }
  return at;
}
