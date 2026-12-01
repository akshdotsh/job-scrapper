// XML and RSS feeds. The parser is lenient (HTML parses too), so the Zod schema that follows
// is what decides whether the body is the feed we expect.
import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';
import { FeedShapeError } from './http';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Ids and postcodes stay strings.
  parseTagValue: false,
  trimValues: true,
});

export function parseXml(provider: string, text: string): unknown {
  // A byte-order mark is not markup.
  const body = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trimStart();
  if (!body.startsWith('<')) {
    throw new FeedShapeError(provider, `body is not XML (starts "${body.slice(0, 60)}")`);
  }
  try {
    return parser.parse(body) as unknown;
  } catch (err) {
    throw new FeedShapeError(provider, `invalid XML: ${String(err)}`);
  }
}

/** Element text: a string, or an object once the element carries attributes. */
export const xmlText = z.union([
  z.string(),
  z.object({ '#text': z.string() }).transform((node) => node['#text']),
]);

/** A repeated element arrives as an array, a single one as the bare value. */
export function oneOrMany<T extends z.ZodType>(schema: T) {
  return z.union([z.array(schema), schema.transform((value) => [value])]);
}
