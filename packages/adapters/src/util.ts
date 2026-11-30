// Small helpers shared by adapters.

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decodes HTML entities once. Greenhouse returns its HTML description entity-escaped. */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = hex ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** ISO timestamp from a string or epoch milliseconds; null when it cannot be read. */
export function toIso(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** True when the text says remote, null when it says nothing either way. */
export function remoteHintFrom(...texts: (string | null | undefined)[]): boolean | null {
  return texts.some((t) => t && /\bremote\b|\banywhere\b|work from home/i.test(t)) ? true : null;
}

/** Joins distinct, non-empty location strings the way a company would write them. */
export function joinLocations(parts: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const value = part?.trim();
    if (value && !seen.has(value.toLowerCase())) {
      seen.add(value.toLowerCase());
      out.push(value);
    }
  }
  return out.join('; ');
}

/** Finds the first regex match in a URL or HTML and returns its first capture group. */
export function firstMatch(
  input: string,
  patterns: RegExp[],
  reserved: string[] = [],
): string | null {
  for (const pattern of patterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    for (const match of input.matchAll(new RegExp(pattern.source, flags))) {
      const raw = match[1];
      if (!raw) continue;
      let value = raw;
      try {
        value = decodeURIComponent(raw);
      } catch {
        // keep the raw value
      }
      if (!reserved.includes(value.toLowerCase())) return value;
    }
  }
  return null;
}
