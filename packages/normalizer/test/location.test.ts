import { describe, expect, it } from 'vitest';
import { normalizeJob, parseLocation } from '../src/index';
import { rawJob } from './helpers';

type Loc = [city: string | null, country: string | null];

/** Real-world location strings as boards write them: [text, locations, countries]. */
const RESOLVED: [string, Loc[], string[]][] = [
  // United States
  ['San Francisco, CA', [['San Francisco', 'US']], ['US']],
  ['New York, NY', [['New York', 'US']], ['US']],
  ['NYC', [['New York', 'US']], ['US']],
  ['New York City, New York, United States', [['New York City', 'US']], ['US']],
  [
    'San Francisco, CA • New York, NY • United States',
    [
      ['San Francisco', 'US'],
      ['New York', 'US'],
    ],
    ['US'],
  ],
  ['Austin, TX or Remote', [['Austin', 'US']], ['US']],
  ['Remote - US', [[null, 'US']], ['US']],
  ['Remote (US)', [[null, 'US']], ['US']],
  ['Remote, USA', [[null, 'US']], ['US']],
  ['U.S. Remote', [[null, 'US']], ['US']],
  ['United States', [[null, 'US']], ['US']],
  ['Seattle, WA / Remote', [['Seattle', 'US']], ['US']],
  ['Washington, D.C.', [['Washington DC', 'US']], ['US']],
  ['San Francisco Bay Area', [['San Francisco', 'US']], ['US']],
  ['Springfield, IL', [['Springfield', 'US']], ['US']],
  ['Cambridge, MA', [['Cambridge', 'US']], ['US']],
  ['Portland, OR', [['Portland', 'US']], ['US']],
  ['Los Angeles, California', [['Los Angeles', 'US']], ['US']],
  ['Lebanon, NH', [['Lebanon', 'US']], ['US']],
  ['Athens, GA', [['Athens', 'US']], ['US']],
  ['Atlanta, Georgia', [['Atlanta', 'US']], ['US']],
  ['New York, NY 10001', [['New York', 'US']], ['US']],
  ['Austin TX', [['Austin', 'US']], ['US']],
  [
    'New York, NY (HQ); Remote (Canada); Remote (US); Miami, FL',
    [
      ['New York', 'US'],
      [null, 'CA'],
      ['Miami', 'US'],
    ],
    ['US', 'CA'],
  ],
  // Canada
  ['Toronto, ON', [['Toronto', 'CA']], ['CA']],
  ['Toronto, ON, CA', [['Toronto', 'CA']], ['CA']],
  ['Vancouver, British Columbia, Canada', [['Vancouver', 'CA']], ['CA']],
  ['London, Ontario', [['London', 'CA']], ['CA']],
  [
    'Remote (US & Canada)',
    [
      [null, 'US'],
      [null, 'CA'],
    ],
    ['US', 'CA'],
  ],
  // Europe
  ['London', [['London', 'GB']], ['GB']],
  ['London, UK', [['London', 'GB']], ['GB']],
  ['London, England, United Kingdom', [['London', 'GB']], ['GB']],
  ['Berlin, Germany', [['Berlin', 'DE']], ['DE']],
  ['Berlin, DE', [['Berlin', 'DE']], ['DE']],
  ['München', [['München', 'DE']], ['DE']],
  ['Amsterdam, NL', [['Amsterdam', 'NL']], ['NL']],
  ['Amsterdam, Noord-Holland, Netherlands', [['Amsterdam', 'NL']], ['NL']],
  ['Paris, Île-de-France, France', [['Paris', 'FR']], ['FR']],
  [
    'Madrid or Barcelona',
    [
      ['Madrid', 'ES'],
      ['Barcelona', 'ES'],
    ],
    ['ES'],
  ],
  ['Stockholm, Sweden (Hybrid)', [['Stockholm', 'SE']], ['SE']],
  ['Zürich, CH', [['Zürich', 'CH']], ['CH']],
  ['Kraków, Poland', [['Kraków', 'PL']], ['PL']],
  ['Leuven, Flemish Brabant, Belgium', [['Leuven', 'BE']], ['BE']],
  ['Dublin, Ireland', [['Dublin', 'IE']], ['IE']],
  ['Lisbon, Portugal / Remote (Portugal)', [['Lisbon', 'PT']], ['PT']],
  [
    'Remote (Germany, Austria, Switzerland)',
    [
      [null, 'DE'],
      [null, 'AT'],
      [null, 'CH'],
    ],
    ['DE', 'AT', 'CH'],
  ],
  ['Tbilisi, Georgia', [['Tbilisi', 'GE']], ['GE']],
  ['The Netherlands', [[null, 'NL']], ['NL']],
  [
    'London, Berlin, Paris',
    [
      ['London', 'GB'],
      ['Berlin', 'DE'],
      ['Paris', 'FR'],
    ],
    ['GB', 'DE', 'FR'],
  ],
  // India
  ['Bengaluru', [['Bengaluru', 'IN']], ['IN']],
  ['Bangalore, Karnataka, India', [['Bangalore', 'IN']], ['IN']],
  ['Bengaluru, KA', [['Bengaluru', 'IN']], ['IN']],
  ['Bangalore, IN', [['Bangalore', 'IN']], ['IN']],
  ['Gurgaon, Haryana', [['Gurgaon', 'IN']], ['IN']],
  ['Gurugram', [['Gurugram', 'IN']], ['IN']],
  ['Delhi NCR', [['Delhi', 'IN']], ['IN']],
  ['New Delhi, India', [['New Delhi', 'IN']], ['IN']],
  ['Noida, UP', [['Noida', 'IN']], ['IN']],
  ['Mumbai (Hybrid)', [['Mumbai', 'IN']], ['IN']],
  ['Bombay', [['Bombay', 'IN']], ['IN']],
  [
    'Hyderabad / Pune / Remote (India)',
    [
      ['Hyderabad', 'IN'],
      ['Pune', 'IN'],
    ],
    ['IN'],
  ],
  ['Chennai, TN', [['Chennai', 'IN']], ['IN']],
  ['Remote in India', [[null, 'IN']], ['IN']],
  ['Pan India', [[null, 'IN']], ['IN']],
  ['Kolkata, West Bengal', [['Kolkata', 'IN']], ['IN']],
  // Rest of the world
  ['Singapore', [[null, 'SG']], ['SG']],
  ['Tel Aviv, Israel', [['Tel Aviv', 'IL']], ['IL']],
  ['Sydney, NSW', [['Sydney', 'AU']], ['AU']],
  ['Dubai, UAE', [['Dubai', 'AE']], ['AE']],
  ['São Paulo, Brazil', [['São Paulo', 'BR']], ['BR']],
  ['San Jose, Costa Rica', [['San Jose', 'CR']], ['CR']],
  ['Seoul', [['Seoul', 'KR']], ['KR']],
  // Comma lists of cities, and city-states listed among cities
  [
    'Bengaluru, Singapore, Dubai',
    [
      ['Bengaluru', 'IN'],
      [null, 'SG'],
      ['Dubai', 'AE'],
    ],
    ['IN', 'SG', 'AE'],
  ],
  [
    'San Francisco, New York',
    [
      ['San Francisco', 'US'],
      ['New York', 'US'],
    ],
    ['US'],
  ],
  ['Buffalo, New York, United States', [['Buffalo', 'US']], ['US']],
  // Office labels and time zones beside a place add nothing
  ['Head Office - Mumbai', [['Mumbai', 'IN']], ['IN']],
  ['Remote - US (PST)', [[null, 'US']], ['US']],
  ['Gurgaon (Sector 44), Haryana, India', [['Gurgaon', 'IN']], ['IN']],
  ['Tel Aviv-Yafo, Tel Aviv District, Israel', [['Tel Aviv-Yafo', 'IL']], ['IL']],
  ['Vancouver, WA', [['Vancouver', 'US']], ['US']],
  ['Paris, TX', [['Paris', 'US']], ['US']],
  [
    'SF / NYC / Remote',
    [
      ['San Francisco', 'US'],
      ['New York', 'US'],
    ],
    ['US'],
  ],
];

describe('parseLocation: places the rules know', () => {
  it.each(RESOLVED)('%s', (text, locations, countries) => {
    const parsed = parseLocation(text);
    expect(parsed.locations).toEqual(locations.map(([city, country]) => ({ city, country })));
    expect(parsed.countries).toEqual(countries);
    expect(parsed.unresolved).toBe(false);
  });
});

/** Region words and bare workplace words: no country, and nothing left unresolved. */
const NO_COUNTRY: [string, boolean][] = [
  ['Remote', false],
  ['Remote - EMEA', true],
  ['EMEA', true],
  ['Europe', true],
  ['Remote, Europe', true],
  ['APAC', true],
  ['LATAM', true],
  ['North America', true],
  ['Remote - Americas', true],
  ['Anywhere', false],
  ['Worldwide', false],
  ['Remote (Global)', false],
  ['', false],
];

describe('parseLocation: regions are not countries', () => {
  it.each(NO_COUNTRY)('%s', (text, region) => {
    const parsed = parseLocation(text);
    expect(parsed.locations).toEqual([]);
    expect(parsed.countries).toEqual([]);
    expect(parsed.hasRegion).toBe(region);
    expect(parsed.unresolved).toBe(false);
  });
});

/** Strings the rules must not guess at: [text, countries they may still report]. */
const UNRESOLVED: [string, string[]][] = [
  ['EMEA, flexible', []],
  ['Flexible', []],
  ['Multiple Locations', []],
  ['Remote (EST hours)', []],
  ['Remote (PST)', []],
  ['Remote (US timezones)', []],
  ['Remote (CA)', []],
  ['Carmel, IN', []],
  ['Georgia', []],
  ['Springfield', []],
  ['London; Somewhere Nice', ['GB']],
];

describe('parseLocation: odd strings go to the fallback', () => {
  it.each(UNRESOLVED)('%s', (text, countries) => {
    const parsed = parseLocation(text);
    expect(parsed.unresolved).toBe(true);
    expect(parsed.countries).toEqual(countries);
  });

  it('adds "location" to unresolved on the job', () => {
    const job = normalizeJob(rawJob({ locationText: 'EMEA, flexible' }));
    expect(job.unresolved).toContain('location');
    expect(job.countries).toEqual([]);
  });
});

describe('parseLocation: the source country hint', () => {
  it.each<[string, string, Loc[]]>([
    ['Seoul', 'KR', [['Seoul', 'KR']]],
    ['Leuven', 'BE', [['Leuven', 'BE']]],
    ['Carmel, IN', 'US', [['Carmel', 'US']]],
    ['Carmel, IN', 'IN', [['Carmel', 'IN']]],
    ['Remote (CA)', 'Canada', [[null, 'CA']]],
    ['North America', 'United States', [[null, 'US']]],
    ['', 'USA', [[null, 'US']]],
    ['Flexible', 'DE', [[null, 'DE']]],
  ])('%s with hint %s', (text, hint, locations) => {
    const parsed = parseLocation(text, hint);
    expect(parsed.locations).toEqual(locations.map(([city, country]) => ({ city, country })));
  });

  it('keeps the countries written in the text when they differ from the hint', () => {
    expect(parseLocation('London', 'US').countries).toEqual(['GB']);
  });

  it('treats a region hint as a region, not a country', () => {
    const parsed = parseLocation('Europe', 'European Union');
    expect(parsed.countries).toEqual([]);
    expect(parsed.hasRegion).toBe(true);
  });
});

describe('country-code prefixes and "or" in any case, as on the Stripe board', () => {
  it.each([
    ['US-San Francisco, US- New York, US-Chicago', ['US']],
    ['US-NYC', ['US']],
    ['US-SF-HQ', ['US']],
    ['US-Seattle, US-Chicago', ['US']],
    ['CA-Toronto; CA-Remote', ['CA']],
    ['CA-Remote', ['CA']],
    ['US-Remote', ['US']],
    ['IN-Bengaluru', ['IN']],
    ['UK-London', ['GB']],
    ['Sydney Or Melbourne', ['AU']],
    ['London OR Dublin', ['GB', 'IE']],
    ['San Francisco Or New York', ['US']],
  ])('%s -> %j', (text, countries) => {
    expect(parseLocation(text).countries).toEqual(countries);
  });

  it('reads the city behind a prefix', () => {
    expect(parseLocation('CA-Toronto').locations).toEqual([{ city: 'Toronto', country: 'CA' }]);
    expect(parseLocation('US-SF-HQ').locations).toEqual([{ city: 'San Francisco', country: 'US' }]);
  });

  it('does not treat "US-based" or a hyphenated word as a prefixed place', () => {
    expect(parseLocation('US-based').countries).toEqual(['US']);
    expect(parseLocation('Stratford-upon-Avon, UK').countries).toEqual(['GB']);
  });
});
