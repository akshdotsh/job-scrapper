// Approximate exchange rates, used only to compare and display salaries across currencies.
// They are static estimates, not live rates: override with FX_RATES_JSON='{"INR":0.0119,...}'
// (US dollars per one unit of the currency) when you want fresher numbers.
const DEFAULT_USD_PER_UNIT: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  INR: 0.012,
  CAD: 0.73,
  AUD: 0.66,
  SGD: 0.75,
  CHF: 1.13,
  SEK: 0.095,
  NOK: 0.093,
  DKK: 0.145,
  PLN: 0.25,
  JPY: 0.0067,
  BRL: 0.18,
  MXN: 0.055,
  AED: 0.272,
  ILS: 0.27,
  NZD: 0.6,
  ZAR: 0.055,
};

export function usdPerUnit(): Record<string, number> {
  const override = process.env.FX_RATES_JSON;
  if (!override) return DEFAULT_USD_PER_UNIT;
  try {
    const parsed = JSON.parse(override) as Record<string, unknown>;
    const merged = { ...DEFAULT_USD_PER_UNIT };
    for (const [code, rate] of Object.entries(parsed)) {
      if (typeof rate === 'number' && rate > 0) merged[code.toUpperCase()] = rate;
    }
    return merged;
  } catch {
    return DEFAULT_USD_PER_UNIT;
  }
}

/** How many of each period make a year, for comparing an hourly rate with an annual salary. */
export const PERIODS_PER_YEAR: Record<string, number> = {
  year: 1,
  month: 12,
  week: 52,
  day: 260,
  hour: 2080,
};

/** Converts an amount between currencies. Null when either currency is unknown. */
export function convertCurrency(amount: number, from: string, to: string): number | null {
  const rates = usdPerUnit();
  const fromRate = rates[from.toUpperCase()];
  const toRate = rates[to.toUpperCase()];
  if (!fromRate || !toRate) return null;
  return (amount * fromRate) / toRate;
}

/** Annual amount in US dollars, or null when the currency is unknown. */
export function annualUsd(amount: number, currency: string, period: string | null): number | null {
  const rate = usdPerUnit()[currency.toUpperCase()];
  if (!rate) return null;
  return amount * rate * (PERIODS_PER_YEAR[period ?? 'year'] ?? 1);
}
