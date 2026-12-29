export const EXIT_OUTCOMES = [
  'Transferred',
  'Released / Bond',
  'Removed / Deported',
  'Voluntary Departure',
  'Other',
] as const;

export type ExitOutcome = (typeof EXIT_OUTCOMES)[number];

export interface ExtractedDetainee {
  name?: string;
  age?: string;
  race?: string;
  sex?: string;
  country?: string;
  ice_case_number?: string;
}

export interface ExtractedDetention {
  jacket_number?: string;
  book_date_gcj?: string;
  departure_date?: string;
  cell?: string;
  days_prior_facility?: string;
  came_from?: string;
  came_from_note?: string;
  sent_to?: string;
  exit_outcome?: string;
  sent_to_note?: string;
  delivering_agency?: string;
}

export interface ExtractedLegal {
  judge_ordered?: string;
  decision_date?: string;
}

export interface ExtractedHabeas {
  notes?: string;
}

export interface ExtractedCorrespondence {
  penpal?: string;
  penpal_user_id?: string;
  loc_note?: string;
}

export interface NormalizedEntity {
  detainee: ExtractedDetainee;
  detention: ExtractedDetention;
  charges: string[];
  legal: ExtractedLegal;
  habeas: ExtractedHabeas;
  correspondence: ExtractedCorrespondence;
  rawJson: string;
}

const ALIAS_MAP: Record<string, string[]> = {
  // Detainee fields
  jacket_number: ['jacket #', 'jacket number', 'jacket', 'jacket_number'],
  name: ['name', 'detainee name', 'name (from jail tracker)', 'full name'],
  age: ['age'],
  race: ['race'],
  sex: ['sex', 'gender'],
  country: ['country', 'coo', 'country of origin', 'nationality'],
  ice_case_number: ['ice case #', 'ice case number', 'a-number', 'a-num', 'case number', 'ice case number/a#', 'a#'],

  // Detention fields
  book_date_gcj: ['book date', 'gcj book date', 'book date in gcj', 'booking date', 'book_date', 'book_date_gcj', 'book date (gcj)', 'gcj booking date', 'date booked', 'arrival date', 'arrival', 'date of arrival'],
  departure_date: [
    'departure date',
    'departure date (or today)',
    'depart date',
    'depart date (or today)',
    'release date',
    'dep date',
    'dep_date',
    'depart_date',
    'departure_date',
    'date of departure',
    'date departed',
    'departed date',
    'departed',
    'departure'
  ],
  cell: ['cell', 'housing', 'cell / pod', 'unit'],
  days_prior_facility: ['days prior facility', 'days prior'],
  came_from: ['came from', 'prior facility', 'transfer from'],
  came_from_note: ['came_from_note', 'came from note', 'origin note', 'prior facility note'],
  sent_to: ['sent to', 'sent to note', 'sent to (or note)', 'destination'],
  exit_outcome: ['exit outcome', 'exit_outcome', 'disposition', 'departure outcome'],
  sent_to_note: ['sent_to_note', 'destination note', 'exit note', 'transfer note'],
  delivering_agency: ['delivering agency', 'agency', 'arresting agency'],

  // Charges
  charges: ['charges', 'charge', 'offense', 'offenses', 'criminal charges'],

  // Legal Proceedings
  judge_ordered: ['judge ordered', 'judge ordered?', 'order'],
  decision_date: ['decision date', 'decision date?', 'order date', 'judge decision date'],

  // Habeas
  habeas_notes: ['notes', 'legal notes', 'habeas notes', 'notes for habeas, ongoing etc', 'notes for habeas', 'habeas/addl info', 'remarks'],

  // Correspondence
  penpal: ['penpal', 'pen pal', 'correspondent'],
  penpal_user_id: ['penpal_user_id', 'penpal user id'],
  loc_note: [
    'locnote/former penpal',
    'locnote / former penpal',
    'locnote & fmr. penpal',
    'locnote & fmr penpal',
    'locnote',
    'loc note',
    'location note',
    'former penpal',
    'existing note or former penpal',
    'existing note or former penpal (do not attempt to add more notes here)'
  ]
};

function normalizeHeaderKey(header: string): string {
  return header.replace(/\s+/g, ' ').trim().toLowerCase();
}

function getField(row: Record<string, any>, key: string): string | undefined {
  const aliases = ALIAS_MAP[key] || [key];
  for (const alias of aliases) {
    if (row[alias] !== undefined && row[alias] !== null && String(row[alias]).trim() !== '') {
      return String(row[alias]).trim();
    }
  }

  // Case-insensitive & whitespace-collapsed fallback
  const rowEntries = Object.entries(row);
  const normalizedEntries = rowEntries.map(([rk, rv]) => ({
    normKey: normalizeHeaderKey(rk),
    val: rv
  }));

  for (const alias of aliases) {
    const lAlias = normalizeHeaderKey(alias);
    for (const entry of normalizedEntries) {
      if (entry.normKey === lAlias && entry.val !== null && entry.val !== undefined && String(entry.val).trim() !== '') {
        return String(entry.val).trim();
      }
    }
  }

  // Safe fuzzy fallback for departure_date headers with extra qualifiers (e.g. "Depart date (or today)?", "GCJ Departure Date")
  if (key === 'departure_date') {
    for (const entry of normalizedEntries) {
      const k = entry.normKey;
      const isDepartureHeader =
        (k.includes('depart') && (k.includes('date') || k === 'depart' || k === 'departed' || k === 'departure')) ||
        k.includes('release date');
      if (isDepartureHeader && entry.val !== null && entry.val !== undefined && String(entry.val).trim() !== '') {
        return String(entry.val).trim();
      }
    }
  }

  // Safe fuzzy fallback for loc_note / former penpal headers (e.g. "Existing Note or former penpal (...)")
  if (key === 'loc_note') {
    for (const entry of normalizedEntries) {
      const k = entry.normKey;
      const isLocNoteHeader =
        k.includes('locnote') ||
        k.includes('loc note') ||
        k.includes('former penpal') ||
        k.includes('fmr. penpal') ||
        k.includes('fmr penpal');
      if (isLocNoteHeader && entry.val !== null && entry.val !== undefined && String(entry.val).trim() !== '') {
        return String(entry.val).trim();
      }
    }
  }

  return undefined;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12'
};

function formatValidYMD(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function normalizeDateString(val: any): string | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim();
  if (!str) return null;

  const lower = str.toLowerCase();
  if (
    lower === 'n/a' ||
    lower === 'na' ||
    lower === 'none' ||
    lower === '-' ||
    lower === '--' ||
    lower === 'null' ||
    lower === 'unknown' ||
    lower === 'false' ||
    lower === 'true' ||
    lower === '=today()' ||
    lower === 'today()' ||
    EXCEL_ERROR_RE.test(str) ||
    /^unclear\b/i.test(str)
  ) {
    return null;
  }
  if (lower === 'present' || lower === 'today' || lower === 'ongoing' || lower === 'in custody' || lower === 'active' || lower === 'current') {
    return str;
  }

  // Check Excel serial number (5 digits with optional fractional time, ~1954-2105)
  if (/^\d{5}(\.\d+)?$/.test(str)) {
    const serial = Math.floor(parseFloat(str));
    if (serial >= 20000 && serial <= 75000) {
      const utcDays = serial - 25569;
      const date = new Date(utcDays * 86400 * 1000);
      if (!isNaN(date.getTime())) {
        return date.toISOString().split('T')[0];
      }
    }
  }

  // Check ISO YYYY-MM-DD or YYYY-M-D (with optional time suffix)
  const iso = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[T\s].*)?$/);
  if (iso) {
    const formatted = formatValidYMD(parseInt(iso[1], 10), parseInt(iso[2], 10), parseInt(iso[3], 10));
    if (formatted) return formatted;
  }

  // Check MM/DD/YYYY or M/D/YYYY or MM-DD-YYYY (with optional time suffix)
  const mdy4 = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[T\s].*)?$/);
  if (mdy4) {
    const formatted = formatValidYMD(parseInt(mdy4[3], 10), parseInt(mdy4[1], 10), parseInt(mdy4[2], 10));
    if (formatted) return formatted;
  }

  // Check MM/DD/YY or M/D/YY or MM-DD-YY (2-digit year, e.g. SheetJS default m/d/yy)
  const mdy2 = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})(?:[T\s].*)?$/);
  if (mdy2) {
    const yy = parseInt(mdy2[3], 10);
    const fullYear = yy >= 70 ? 1900 + yy : 2000 + yy;
    const formatted = formatValidYMD(fullYear, parseInt(mdy2[1], 10), parseInt(mdy2[2], 10));
    if (formatted) return formatted;
  }

  // Check Month-name formats: "May 15, 2025", "May 15 25", "15-May-2025", "15 May 25"
  const monFirst = str.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{2}|\d{4})$/);
  if (monFirst) {
    const monthStr = MONTH_MAP[monFirst[1].toLowerCase()];
    if (monthStr) {
      const rawYear = parseInt(monFirst[3], 10);
      const fullYear = monFirst[3].length === 2 ? (rawYear >= 70 ? 1900 + rawYear : 2000 + rawYear) : rawYear;
      const formatted = formatValidYMD(fullYear, parseInt(monthStr, 10), parseInt(monFirst[2], 10));
      if (formatted) return formatted;
    }
  }

  const dayFirst = str.match(/^(\d{1,2})[\s\-]([A-Za-z]+)\.?[\s\-](\d{2}|\d{4})$/);
  if (dayFirst) {
    const monthStr = MONTH_MAP[dayFirst[2].toLowerCase()];
    if (monthStr) {
      const rawYear = parseInt(dayFirst[3], 10);
      const fullYear = dayFirst[3].length === 2 ? (rawYear >= 70 ? 1900 + rawYear : 2000 + rawYear) : rawYear;
      const formatted = formatValidYMD(fullYear, parseInt(monthStr, 10), parseInt(dayFirst[1], 10));
      if (formatted) return formatted;
    }
  }

  return str;
}

const EXCEL_ERROR_RE = /^#(REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)$/i;
const EMPTY_PLACEHOLDER_VALUES = new Set(['none', 'n/a', 'na', '-', '--', '?', 'null', 'unknown']);
const NEGATIVE_PENPAL_VALUES = new Set(['none', 'n/a', 'na', 'no', '-', '--', '?', 'null', 'false', 'true', '0']);
const FACILITY_MATCH_SUFFIX_RE = /(?:\s*[:\-–—]\s*|\s+)(?:A#?\s*match(?:\s+w\/|\s+with)?|F\/L\s*match|Full\s*match|Part\s*match|Near\s*match|BN\s+match|Criminal\s+list\s+match|exact\s+name\s+match|match(?=\s*(?:[-–—:]|w\/|with\b|$))).*$/i;
const NUMERIC_OR_ANUM_RE = /^a?[\d\s\-./]+$/i;
const VOLUNTEER_PROMPT_RE = /^(?:enter\s+dec(?:\s+date)?|enter\b.*\bdate)\s*:?$/i;

// Strict calendar date parser for fields like decision_date that must never store A-numbers, Country text, or status labels
export function normalizeStrictDateString(val: any): string | null {
  const parsed = normalizeDateString(val);
  if (!parsed) return null;
  const m = parsed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return formatValidYMD(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));
}

export function normalizeCountry(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const val = String(raw).trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  if (
    EXCEL_ERROR_RE.test(val) ||
    /^unclear\b/i.test(val) ||
    lower === '0' ||
    lower === 'false' ||
    lower === 'true' ||
    EMPTY_PLACEHOLDER_VALUES.has(lower)
  ) {
    return undefined;
  }
  return val;
}

export function normalizeIceCaseNumber(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const val = String(raw).trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  if (
    EXCEL_ERROR_RE.test(val) ||
    /^unclear\b/i.test(val) ||
    lower === '0' ||
    lower === 'false' ||
    lower === 'true' ||
    EMPTY_PLACEHOLDER_VALUES.has(lower)
  ) {
    return undefined;
  }
  return val;
}

export function normalizeFacilityName(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  let val = String(raw).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!val) return undefined;
  if (EXCEL_ERROR_RE.test(val)) return undefined;
  if (/^unclear\b/i.test(val)) return undefined;

  // Strip cross-sheet match diagnostic suffix ("<Facility> A#match w/ <PII>", "F/LMatch - ...", "FullMatch", "PartMatch with ...", "NearMatch ...", etc.)
  val = val.replace(FACILITY_MATCH_SUFFIX_RE, '').replace(/[\s:\-–—,]+$/, '').trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  if (EXCEL_ERROR_RE.test(val) || /^unclear\b/i.test(val) || lower === '0' || lower === 'false' || lower === 'true' || EMPTY_PLACEHOLDER_VALUES.has(lower)) {
    return undefined;
  }
  return val;
}

export function normalizeFacilityAliasKey(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function normalizeExitOutcome(raw: any): ExitOutcome | undefined {
  if (raw === null || raw === undefined) return undefined;
  const val = String(raw).replace(/\s+/g, ' ').trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  if (EXCEL_ERROR_RE.test(val) || /^unclear\b/i.test(val) || EMPTY_PLACEHOLDER_VALUES.has(lower) || lower === '0' || lower === 'false' || lower === 'true') {
    return undefined;
  }
  if (lower === 'transferred' || lower === 'transfer') return 'Transferred';
  if (lower === 'released / bond' || /\b(released?|bond(?:ed)?(?:\s+out)?|ror|isap|parol(?:ed|e)|osup|order of supervision)\b/i.test(val)) {
    return 'Released / Bond';
  }
  if (lower === 'voluntary departure' || /\b(vol(?:untary)?\s*dep(?:arture)?|voldep)\b/i.test(val)) {
    return 'Voluntary Departure';
  }
  if (lower === 'removed / deported' || /\b(remov(?:ed|al)|deport(?:ed|ation)|repatriat(?:ed|ion)|expell?ed)\b/i.test(val)) {
    return 'Removed / Deported';
  }
  if (lower === 'other') return 'Other';
  return undefined;
}

export function normalizeSentToNote(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    EXCEL_ERROR_RE.test(trimmed) ||
    /^unclear\b/i.test(trimmed) ||
    lower === '0' ||
    lower === 'false' ||
    lower === 'true' ||
    EMPTY_PLACEHOLDER_VALUES.has(lower)
  ) {
    return undefined;
  }
  return trimmed.slice(0, 500);
}

export interface DestinationAttribution {
  exit_outcome?: ExitOutcome;
  sent_to?: string;
  sent_to_id?: number;
  sent_to_note?: string;
  /** Normalized facility/alias key from `knownFacilitiesByNorm` that produced this match (when matched against known facilities/aliases). */
  matched_key?: string;
}

const US_STATE_CODES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'DC', 'PR', 'VI', 'GU', 'AS', 'MP',
]);

// 2-letter US postal codes that are also common English words — require uppercase when used in "City, ST"
const AMBIGUOUS_STATE_CODES = new Set(['OK', 'OR', 'IN', 'ME', 'HI', 'OH', 'ID', 'PA', 'MA', 'DE', 'AL', 'LA', 'CO', 'MD']);

const US_STATE_NAMES_TO_CODE: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO',
  montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'district of columbia': 'DC', 'puerto rico': 'PR',
};

const NON_CITY_WORDS = new Set([
  'unknown', 'none', 'na', 'other', 'tbd', 'home', 'family', 'mom', 'dad', 'wife', 'husband',
  'brother', 'sister', 'attorney', 'lawyer', 'call', 'called', 'said', 'per', 'waiting',
  'confirmed', 'confirm', 'released', 'release', 'bond', 'bonded', 'deported', 'deportation',
  'removed', 'removal', 'transferred', 'transfer', 'custody', 'went', 'left', 'yes', 'no',
  'maybe', 'not', 'check', 'ask', 'see', 'note', 'notes', 'pending', 'unclear', 'unsure',
  'in', 'to', 'at', 'of', 'from', 'for', 'by', 'on', 'the', 'and', 'or', 'a', 'an', 'with',
  'via', 'near', 'was', 'is', 'are', 'be', 'has', 'had', 'his', 'her', 'their', 'our', 'my',
  'bus', 'van', 'flight', 'plane', 'court', 'judge', 'ice', 'another', 'back', 'still',
]);

const EXPLICIT_FACILITY_TYPE_RE = /\b(?:detention\s+(?:center|facility|complex)|processing\s+center|correctional\s+(?:center|facility|institution|complex)|county\s+jail|regional\s+jail|staging\s+facility|holding\s+facility|ice\s+facility|service\s+processing\s+center|jail|ipc|spc|cdf|fdc|mcc|mdc|fci|usp)\b/i;

const NARRATIVE_START_RE = /^(?:per|called|call|mom|dad|wife|husband|family|attorney|lawyer|waiting|still|left|went|sent|said|told|asked|check|maybe|possibly|probably|think|heard|not|no|never|unknown|unsure|unclear|if|when|after|before|due|because)\b/i;

const GENERIC_FACILITY_FILLER_WORDS = new Set([
  'the', 'a', 'an', 'other', 'another', 'ice', 'local', 'federal', 'county', 'state', 'regional',
  'new', 'old', 'unknown', 'detention', 'processing', 'correctional', 'staging', 'holding',
  'service', 'center', 'facility', 'complex', 'institution', 'jail', 'ipc', 'spc', 'cdf',
  'fdc', 'mcc', 'mdc', 'fci', 'usp', 'of', 'in', 'at', 'for', 'and',
]);

function resolveUsStateCode(rawToken: string): string | null {
  const cleaned = rawToken.replace(/\.$/, '').trim();
  if (!cleaned) return null;
  if (cleaned.length === 2) {
    const upper = cleaned.toUpperCase();
    if (!US_STATE_CODES.has(upper)) return null;
    // For English-word codes like "ok", "or", "in", "me", require uppercase (e.g. "Tulsa, OK", not "call mom, ok")
    if (AMBIGUOUS_STATE_CODES.has(upper) && cleaned !== upper) return null;
    return upper;
  }
  return US_STATE_NAMES_TO_CODE[cleaned.toLowerCase()] || null;
}

function isPlausibleCityName(rawCity: string, maxWords = 4): boolean {
  const city = rawCity.replace(/\s+/g, ' ').trim();
  if (city.length < 2 || city.length > 45) return false;
  // Letters, spaces, periods (St., Ste., Mt.), hyphens, apostrophes only (no digits or sentence punctuation)
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ.\-'\s]*[A-Za-zÀ-ÖØ-öø-ÿ.]$/.test(city)) return false;
  const words = city.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > maxWords) return false;
  if (normalizeExitOutcome(city)) return false;
  for (const w of words) {
    if (NON_CITY_WORDS.has(w.toLowerCase().replace(/[.'-]/g, ''))) return false;
  }
  return true;
}

function isPlausibleExplicitFacilityName(rawFac: string): boolean {
  const fac = rawFac.replace(/\s+/g, ' ').trim();
  if (fac.length < 4 || fac.length > 90) return false;
  if (/[?!]/.test(fac)) return false;
  if (NARRATIVE_START_RE.test(fac)) return false;
  if (normalizeExitOutcome(fac)) return false;
  if (!EXPLICIT_FACILITY_TYPE_RE.test(fac)) return false;
  const words = fac.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 8) return false;
  // Must include at least one specific proper/location token beyond generic words like "County Jail" or "ICE Detention Center"
  const specificTokens = words.filter(w => {
    const clean = w.toLowerCase().replace(/[^a-zà-öø-ÿ]/g, '');
    return clean.length >= 2 && !GENERIC_FACILITY_FILLER_WORDS.has(clean);
  });
  return specificTokens.length >= 1;
}

/**
 * Checks whether `after` begins with a ", <US State>" qualifier (e.g. ", TX", ", Texas", ", LA - note").
 * Used to avoid mistaking a "City, ST" comma for a "<Facility>, <note>" separator.
 */
function startsWithCommaUsState(after: string): boolean {
  const m = after.match(/^\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)(?=$|[\s\-–—:,;/)])/);
  if (!m) return false;
  return resolveUsStateCode(m[1]) !== null;
}

/**
 * Parses standard "City, ST" (or "City, State") and space-separated "City ST" locations,
 * plus parenthetical facility qualifiers like "Chase (KS)" or "Prairieland (Alvarado, TX)",
 * optionally paired with a leading/trailing note:
 * - "Alvarado, TX" / "Alvarado TX" -> { facility: "Alvarado, TX" }
 * - "Alvarado, TX - mom called 4/12" / "Alvarado TX - mom called 4/12" -> { facility: "Alvarado, TX", remainder: "mom called 4/12" }
 * - "Alvarado, TX (confirmed)" -> { facility: "Alvarado, TX", remainder: "confirmed" }
 * - "Alvarado, TX, confirmed 4/12" -> { facility: "Alvarado, TX", remainder: "confirmed 4/12" }
 * - "Chase (KS)" / "Chase (KS) - mom called" -> { facility: "Chase (KS)", remainder? }
 * - "Prairieland (Alvarado, TX)" -> { facility: "Prairieland (Alvarado, TX)" }
 * - "confirmed (Alvarado, TX)" -> { facility: "Alvarado, TX", remainder: "confirmed" }
 * - "per family 4/12 - Alexandria, LA" -> { facility: "Alexandria, LA", remainder: "per family 4/12" }
 * - "Bonded out from El Paso, TX" -> { facility: "El Paso, TX", remainder: "Bonded out" }
 */
export function parseCityStateDestination(
  rawText: string
): { facility: string; remainder?: string } | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text || text.length < 5) return null;

  // 0a. Parenthetical state qualifier: "<Place> (<ST>)" with optional trailing note (e.g. "Chase (KS)", "Winn (LA) - bus 4/12")
  const parenState = text.match(
    /^([^()\-–—:,;/]{2,60}?)\s*\(([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)\)(?:$|\s*[-–—:,;/]\s*(.+)$)/
  );
  if (parenState) {
    const place = parenState[1].trim();
    const stateCode = resolveUsStateCode(parenState[2]);
    const rem = parenState[3]?.trim();
    if (stateCode && (isPlausibleCityName(place) || isPlausibleExplicitFacilityName(place))) {
      return { facility: `${place} (${stateCode})`, ...(rem ? { remainder: rem } : {}) };
    }
  }

  // 0b. Parenthetical city/state qualifier: "<Place> (<City, ST>)" vs "<note> (<City, ST>)"
  const parenCityState = text.match(
    /^(.+?)\s*\(([^()]+?)\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)\)(?:$|\s*[-–—:,;/]\s*(.+)$)/
  );
  if (parenCityState) {
    const before = parenCityState[1].replace(/[\s\-–—:,;/]+$/, '').trim();
    const city = parenCityState[2].trim();
    const stateCode = resolveUsStateCode(parenCityState[3]);
    const trailingRem = parenCityState[4]?.trim();
    if (stateCode && isPlausibleCityName(city) && before) {
      if (isPlausibleCityName(before) || isPlausibleExplicitFacilityName(before)) {
        // Facility name with parenthetical location: "Prairieland (Alvarado, TX)" [+ optional trailing note]
        return {
          facility: `${before} (${city}, ${stateCode})`,
          ...(trailingRem ? { remainder: trailingRem } : {}),
        };
      }
      if (!trailingRem) {
        // Narrative note + parenthetical location: "confirmed (Alvarado, TX)"
        return { facility: `${city}, ${stateCode}`, remainder: before };
      }
    }
  }

  // 1. Exact "City, ST" or "City, State"
  const exact = text.match(/^([^,;\-–—:()/]+?)\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)$/);
  if (exact) {
    const city = exact[1].trim();
    const stateCode = resolveUsStateCode(exact[2]);
    if (stateCode && isPlausibleCityName(city)) {
      return { facility: `${city}, ${stateCode}` };
    }
  }

  // 2. Leading "City, ST" + separator/parens + note (e.g. "Alvarado, TX - mom called", "Alvarado, TX (confirmed)", "Alvarado, TX, per family")
  const leading = text.match(
    /^([^,;\-–—:()/]+?)\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)(?:\s*[-–—:,;/]\s*|\s*\()(.+)$/
  );
  if (leading) {
    const city = leading[1].trim();
    const stateCode = resolveUsStateCode(leading[2]);
    let rem = leading[3].trim();
    if (text.includes('(') && rem.endsWith(')') && !rem.includes('(')) {
      rem = rem.slice(0, -1).trim();
    }
    if (stateCode && isPlausibleCityName(city) && rem) {
      return { facility: `${city}, ${stateCode}`, remainder: rem };
    }
  }

  // 3. Space-separated "City ST" (exact or leading + separator/parens + note, e.g. "Alvarado TX", "El Paso TX - mom called")
  const exactSpace = text.match(/^([^,;\-–—:()/]+?)\s+([A-Za-z]{2})$/);
  if (exactSpace) {
    const city = exactSpace[1].trim();
    const stateCode = resolveUsStateCode(exactSpace[2]);
    if (stateCode && isPlausibleCityName(city, 3)) {
      return { facility: `${city}, ${stateCode}` };
    }
  }

  const leadingSpace = text.match(
    /^([^,;\-–—:()/]+?)\s+([A-Za-z]{2})(?:\s*[-–—:,;/]\s*|\s*\()(.+)$/
  );
  if (leadingSpace) {
    const city = leadingSpace[1].trim();
    const stateCode = resolveUsStateCode(leadingSpace[2]);
    let rem = leadingSpace[3].trim();
    if (text.includes('(') && rem.endsWith(')') && !rem.includes('(')) {
      rem = rem.slice(0, -1).trim();
    }
    if (stateCode && isPlausibleCityName(city, 3) && rem) {
      return { facility: `${city}, ${stateCode}`, remainder: rem };
    }
  }

  // 4. Trailing "<note> - City, ST" / "<note> - City ST" / "<note> transferred to City, ST" / "<outcome> from City, ST"
  const trailing = text.match(
    /^(.+?)(?:\s*[-–—:;]\s*|\s+(?:transferred|transfer|sent|moved)\s+to\s+|\s+(?:from|at)\s+)([^,;\-–—:()/]+?)(?:\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)|\s+([A-Za-z]{2}))$/i
  );
  if (trailing) {
    const rem = trailing[1].replace(/[\s\-–—:,;/]+$/, '').trim();
    const city = trailing[2].trim();
    const rawState = trailing[3] || trailing[4] || '';
    const isSpaceForm = !trailing[3] && Boolean(trailing[4]);
    const stateCode = resolveUsStateCode(rawState);
    const tailLen = trailing[2].length + rawState.length + (isSpaceForm ? 1 : 2);
    const matchedFromAt = /\s+(?:from|at)\s+$/i.test(text.slice(0, Math.max(0, text.length - tailLen)));
    if (stateCode && isPlausibleCityName(city, isSpaceForm ? 3 : 4) && rem) {
      // If joined by "from/at", require an outcome hint in the remainder (e.g. "Bonded out from El Paso, TX")
      if (!matchedFromAt || (normalizeExitOutcome(rem) && normalizeExitOutcome(rem) !== 'Transferred')) {
        return { facility: `${city}, ${stateCode}`, remainder: rem };
      }
    }
  }

  return null;
}

/**
 * Recognizes explicit detention/correctional facility names (e.g. "Prairieland Detention Center",
 * "Alexandria Staging Facility - bus 4/12", "Kay County Jail (confirmed)",
 * "per family - Pine Prairie ICE Processing Center") without creating facilities from generic/outcome phrases.
 */
export function parseExplicitFacilityDestination(
  rawText: string
): { facility: string; remainder?: string } | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text || text.length < 4 || !EXPLICIT_FACILITY_TYPE_RE.test(text)) return null;

  // 1. Leading "<Explicit Facility> <sep|parens> <note>"
  const leadParen = text.match(/^([^()]{4,90}?)\s*\(([^()]+)\)\s*$/);
  if (leadParen) {
    const left = leadParen[1].trim();
    const inside = leadParen[2].trim();
    if (isPlausibleExplicitFacilityName(left)) {
      return { facility: left, remainder: inside };
    }
  }

  const leadSep = text.match(/^(.{4,90}?)\s*(?:[-–—:;]|\/)\s*(.+)$/);
  if (leadSep) {
    const left = leadSep[1].trim();
    const right = leadSep[2].trim();
    if (isPlausibleExplicitFacilityName(left) && right) {
      return { facility: left, remainder: right };
    }
    if (isPlausibleExplicitFacilityName(right) && left) {
      return { facility: right, remainder: left };
    }
  }

  // 2. Trailing "<note> transferred/sent/moved to <Explicit Facility>" or "<outcome> from/at <Explicit Facility>"
  const verbSplit = text.match(
    /^(.+?)\s+(?:(?:transferred|transfer|sent|moved)\s+to|(from|at))\s+(.{4,90})$/i
  );
  if (verbSplit) {
    const rem = verbSplit[1].replace(/[\s\-–—:,;/]+$/, '').trim();
    const usedFromAt = Boolean(verbSplit[2]);
    const right = verbSplit[3].trim();
    if (isPlausibleExplicitFacilityName(right) && rem) {
      if (!usedFromAt || (normalizeExitOutcome(rem) && normalizeExitOutcome(rem) !== 'Transferred')) {
        return { facility: right, remainder: rem };
      }
    }
  }

  // 3. Whole string is an explicit facility name (e.g. "Prairieland Detention Center")
  if (isPlausibleExplicitFacilityName(text)) {
    return { facility: text };
  }

  return null;
}

/**
 * Deterministically inspects a raw "Sent To (or note)" string against known canonical
 * facilities + aliases, explicit facility names, standard US "City, ST" / "City ST" /
 * parenthetical state/city locations, and exit-outcome rules.
 * - Known facility / alias (or "<facility> - <note>" / "<note> - <facility>" / "transferred to <facility> ...")
 *   -> exit_outcome = 'Transferred' (or detected outcome), sent_to = canonical name, optional sent_to_note
 * - Explicit facility-type name (e.g. "Prairieland Detention Center", "Alexandria Staging Facility - bus 4/12")
 *   -> assumed as a physical destination facility with any split note preserved in sent_to_note
 * - Standard US "City, ST" / "City ST" / "Facility (ST)" / "Facility (City, ST)" location
 *   -> assumed as a physical destination facility with any trailing/leading note preserved in sent_to_note
 * - Known outcome keyword (Released, Bond, ISAP, Removed, Deported, VolDep)
 *   -> exit_outcome = canonical outcome, sent_to = undefined, detail kept in sent_to_note
 * - Anything unrecognized
 *   -> quarantined safely in sent_to_note (never auto-creates a polluted row in `facilities`)
 */
export function classifyDestinationText(
  rawSentTo: string | null | undefined,
  knownFacilitiesByNorm: Map<string, { id: number; name: string }>,
  explicitOutcome?: string | null,
  explicitNote?: string | null,
  options?: { allowCityState?: boolean; allowAutoFacility?: boolean }
): DestinationAttribution {
  const allowAutoFacility =
    options?.allowAutoFacility !== undefined
      ? options.allowAutoFacility
      : options?.allowCityState !== false;
  const normExplicitOutcome = normalizeExitOutcome(explicitOutcome);
  const normExplicitNote = normalizeSentToNote(explicitNote);
  const cleaned = normalizeFacilityName(rawSentTo);

  if (!cleaned) {
    return {
      exit_outcome: normExplicitOutcome,
      sent_to: undefined,
      sent_to_id: undefined,
      sent_to_note: normExplicitNote,
    };
  }

  const combineNotes = (extracted?: string): string | undefined => {
    const a = extracted?.trim();
    const b = normExplicitNote?.trim();
    if (a && b) {
      if (a.toLowerCase() === b.toLowerCase()) return b;
      return `${a} — ${b}`.slice(0, 500);
    }
    return a || b || undefined;
  };

  // 1. Exact match against canonical facilities or saved aliases
  const exactKey = normalizeFacilityAliasKey(cleaned);
  const exactHit = knownFacilitiesByNorm.get(exactKey);
  if (exactHit) {
    return {
      exit_outcome: normExplicitOutcome || 'Transferred',
      sent_to: exactHit.name,
      sent_to_id: exactHit.id,
      sent_to_note: normExplicitNote,
      matched_key: exactKey,
    };
  }

  // 2. Strip optional leading transfer verb ("transferred to ", "sent to ", "moved to ") and retry exact/prefix match
  const strippedTransfer = cleaned.replace(/^(?:transferred|transfer|sent|moved)\s+to\s+/i, '').trim();
  const hadTransferPrefix = strippedTransfer.length > 0 && strippedTransfer.length < cleaned.length;
  if (hadTransferPrefix) {
    const afterPrefixKey = normalizeFacilityAliasKey(strippedTransfer);
    const afterPrefixHit = knownFacilitiesByNorm.get(afterPrefixKey);
    if (afterPrefixHit) {
      return {
        exit_outcome: normExplicitOutcome || 'Transferred',
        sent_to: afterPrefixHit.name,
        sent_to_id: afterPrefixHit.id,
        sent_to_note: normExplicitNote,
        matched_key: afterPrefixKey,
      };
    }
  }

  // Helper: pick exit outcome for a matched facility + optional remainder note
  const resolveOutcomeWithFacility = (remainder?: string): ExitOutcome => {
    if (normExplicitOutcome) return normExplicitOutcome;
    if (remainder) {
      const remainderOutcome = normalizeExitOutcome(remainder);
      if (remainderOutcome && remainderOutcome !== 'Transferred') {
        return remainderOutcome;
      }
    }
    return 'Transferred';
  };

  // 3. Compound "<Known Facility> <separator> <note>" (longest alias prefix wins)
  const candidateText = hadTransferPrefix ? strippedTransfer : cleaned;
  const normalizedCandidate = candidateText.replace(/\s+/g, ' ').trim();
  const candidateLower = normalizedCandidate.toLowerCase();
  let bestPrefix: { aliasKey: string; aliasLen: number; hit: { id: number; name: string }; remainder: string } | null = null;
  for (const [aliasKey, hit] of knownFacilitiesByNorm.entries()) {
    if (!aliasKey || aliasKey.length < 2) continue;
    if (!candidateLower.startsWith(aliasKey)) continue;
    if (candidateLower.length <= aliasKey.length) continue;
    const after = normalizedCandidate.slice(aliasKey.length);
    // Do NOT treat ", <US State>" after a city name (e.g. "Alexandria, LA") as a note separator
    if (startsWithCommaUsState(after)) continue;
    const sepMatch = after.match(/^(?:\s*[-–—:,;/]\s*|\s*\()(.+)$/);
    if (sepMatch) {
      let rem = sepMatch[1].trim();
      const wasParen = after.trimStart().startsWith('(');
      if (wasParen && rem.endsWith(')')) {
        rem = rem.slice(0, -1).trim();
      }
      // Do NOT treat "(ST)" or "(City, ST)" location qualifiers (e.g. "Chase (KS)", "Prairieland (Alvarado, TX)") as a note
      if (wasParen && (resolveUsStateCode(rem) !== null || /^[^,()]+,\s*[A-Za-z]{2,}\.?$/.test(rem))) {
        continue;
      }
      if (!bestPrefix || aliasKey.length > bestPrefix.aliasLen) {
        bestPrefix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: rem };
      }
    }
  }
  if (bestPrefix) {
    return {
      exit_outcome: resolveOutcomeWithFacility(bestPrefix.remainder),
      sent_to: bestPrefix.hit.name,
      sent_to_id: bestPrefix.hit.id,
      sent_to_note: combineNotes(bestPrefix.remainder),
      matched_key: bestPrefix.aliasKey,
    };
  }

  // 3b. Compound "<note> <separator|transfer phrase|parens> <Known Facility>" (longest alias suffix wins)
  // Examples: "per family 4/12 - Chase", "confirmed (Clay)", "mom called, transferred to SteGen", "Bonded out from Clay"
  let bestSuffix: { aliasKey: string; aliasLen: number; hit: { id: number; name: string }; remainder: string } | null = null;
  for (const [aliasKey, hit] of knownFacilitiesByNorm.entries()) {
    if (!aliasKey || aliasKey.length < 2) continue;

    // Parenthetical suffix: "<note> (<Known Facility>)"
    if (candidateLower.endsWith(`(${aliasKey})`) && candidateLower.length > aliasKey.length + 2) {
      const before = normalizedCandidate.slice(0, normalizedCandidate.length - aliasKey.length - 2).replace(/[\s\-–—:,;/]+$/, '').trim();
      if (before && (!bestSuffix || aliasKey.length > bestSuffix.aliasLen)) {
        bestSuffix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: before };
      }
      continue;
    }

    if (!candidateLower.endsWith(aliasKey) || candidateLower.length <= aliasKey.length) continue;
    const beforeRaw = normalizedCandidate.slice(0, normalizedCandidate.length - aliasKey.length);
    // Match explicit punctuation separator or transfer verb phrase
    const sepSuffixMatch = beforeRaw.match(/^(.+?)(?:\s*[-–—:,;/]\s*|\s+(?:transferred|transfer|sent|moved)\s+to\s+)$/i);
    if (sepSuffixMatch) {
      const rem = sepSuffixMatch[1].replace(/[\s\-–—:,;/]+$/, '').trim();
      if (rem && (!bestSuffix || aliasKey.length > bestSuffix.aliasLen)) {
        bestSuffix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: rem };
      }
      continue;
    }
    // Match "<outcome phrase> from/at <Known Facility>" (require >= 3 char alias to avoid short-word false matches)
    if (aliasKey.length >= 3) {
      const prepMatch = beforeRaw.match(/^(.+?)\s+(?:from|at)\s+$/i);
      if (prepMatch) {
        const rem = prepMatch[1].trim();
        const remOutcome = normalizeExitOutcome(rem);
        if (rem && remOutcome && remOutcome !== 'Transferred') {
          if (!bestSuffix || aliasKey.length > bestSuffix.aliasLen) {
            bestSuffix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: rem };
          }
        }
      }
    }
  }
  if (bestSuffix) {
    return {
      exit_outcome: resolveOutcomeWithFacility(bestSuffix.remainder),
      sent_to: bestSuffix.hit.name,
      sent_to_id: bestSuffix.hit.id,
      sent_to_note: combineNotes(bestSuffix.remainder),
      matched_key: bestSuffix.aliasKey,
    };
  }

  // 3c. Standard US "City, ST" / "City ST" / "Facility (ST)" / "Facility (City, ST)" locations
  // Always checks knownFacilitiesByNorm after normalizing so saved aliases still apply even when `allowAutoFacility` is false.
  const cityState = parseCityStateDestination(normalizedCandidate);
  if (cityState) {
    const cityStateKey = normalizeFacilityAliasKey(cityState.facility);
    const normalizedHit = knownFacilitiesByNorm.get(cityStateKey);
    if (normalizedHit) {
      return {
        exit_outcome: resolveOutcomeWithFacility(cityState.remainder),
        sent_to: normalizedHit.name,
        sent_to_id: normalizedHit.id,
        sent_to_note: combineNotes(cityState.remainder),
        matched_key: cityStateKey,
      };
    }
    if (allowAutoFacility) {
      return {
        exit_outcome: resolveOutcomeWithFacility(cityState.remainder),
        sent_to: cityState.facility,
        sent_to_id: undefined,
        sent_to_note: combineNotes(cityState.remainder),
      };
    }
  }

  // 3d. Explicit facility-type names (e.g. "Prairieland Detention Center", "Alexandria Staging Facility - bus 4/12")
  const explicitFac = parseExplicitFacilityDestination(normalizedCandidate);
  if (explicitFac) {
    const facKey = normalizeFacilityAliasKey(explicitFac.facility);
    const normalizedHit = knownFacilitiesByNorm.get(facKey);
    if (normalizedHit) {
      return {
        exit_outcome: resolveOutcomeWithFacility(explicitFac.remainder),
        sent_to: normalizedHit.name,
        sent_to_id: normalizedHit.id,
        sent_to_note: combineNotes(explicitFac.remainder),
        matched_key: facKey,
      };
    }
    if (allowAutoFacility) {
      return {
        exit_outcome: resolveOutcomeWithFacility(explicitFac.remainder),
        sent_to: explicitFac.facility,
        sent_to_id: undefined,
        sent_to_note: combineNotes(explicitFac.remainder),
      };
    }
  }

  // 4. Outcome keyword attribution (Released / Bond, Voluntary Departure, Removed / Deported)
  const detectedOutcome = normalizeExitOutcome(cleaned);
  if (detectedOutcome && detectedOutcome !== 'Transferred') {
    const noteIfAddsDetail =
      cleaned.toLowerCase() === detectedOutcome.toLowerCase() ? undefined : cleaned;
    return {
      exit_outcome: normExplicitOutcome || detectedOutcome,
      sent_to: undefined,
      sent_to_id: undefined,
      sent_to_note: combineNotes(noteIfAddsDetail),
    };
  }

  // 5. Unrecognized string -> quarantine safely into sent_to_note without creating a facility row
  return {
    exit_outcome: normExplicitOutcome || (hadTransferPrefix ? 'Transferred' : undefined),
    sent_to: undefined,
    sent_to_id: undefined,
    sent_to_note: combineNotes(cleaned),
  };
}

export interface OriginAttribution {
  came_from?: string;
  came_from_id?: number;
  came_from_note?: string;
  matched_key?: string;
}

/**
 * Deterministically inspects a raw "Came From" string against known canonical
 * facilities + aliases, explicit facility names, and standard US location formats.
 * Mirrors `classifyDestinationText()` without departure-only `exit_outcome` rules:
 * - Known facility / alias (or "<facility> - <note>" / "<note> - <facility>")
 *   -> came_from = canonical name, optional came_from_note
 * - Explicit facility-type name / US "City, ST" / "City ST" / "Facility (ST)" / "Facility (City, ST)"
 *   -> came_from = facility name, optional came_from_note
 * - Unrecognized string
 *   -> quarantined safely in came_from_note (came_from = undefined) for triage in Unmapped Origins
 */
export function classifyOriginText(
  rawCameFrom: string | null | undefined,
  knownFacilitiesByNorm: Map<string, { id: number; name: string }>,
  explicitNote?: string | null,
  options?: { allowAutoFacility?: boolean }
): OriginAttribution {
  const allowAutoFacility = options?.allowAutoFacility !== false;
  const normExplicitNote = normalizeSentToNote(explicitNote);
  const cleaned = normalizeFacilityName(rawCameFrom);

  if (!cleaned) {
    return {
      came_from: undefined,
      came_from_id: undefined,
      came_from_note: normExplicitNote,
    };
  }

  const combineNotes = (extracted?: string): string | undefined => {
    const a = extracted?.trim();
    const b = normExplicitNote?.trim();
    if (a && b) {
      if (a.toLowerCase() === b.toLowerCase()) return b;
      return `${a} — ${b}`.slice(0, 500);
    }
    return a || b || undefined;
  };

  // 1. Exact match against canonical facilities or saved aliases
  const exactKey = normalizeFacilityAliasKey(cleaned);
  const exactHit = knownFacilitiesByNorm.get(exactKey);
  if (exactHit) {
    return {
      came_from: exactHit.name,
      came_from_id: exactHit.id,
      came_from_note: normExplicitNote,
      matched_key: exactKey,
    };
  }

  // 2. Strip optional leading origin verb ("transferred from ", "came from ", "from ") and retry exact match
  const strippedOrigin = cleaned.replace(/^(?:transferred|transfer|came|moved|sent)\s+from\s+|^from\s+/i, '').trim();
  const hadOriginPrefix = strippedOrigin.length > 0 && strippedOrigin.length < cleaned.length;
  if (hadOriginPrefix) {
    const afterPrefixKey = normalizeFacilityAliasKey(strippedOrigin);
    const afterPrefixHit = knownFacilitiesByNorm.get(afterPrefixKey);
    if (afterPrefixHit) {
      return {
        came_from: afterPrefixHit.name,
        came_from_id: afterPrefixHit.id,
        came_from_note: normExplicitNote,
        matched_key: afterPrefixKey,
      };
    }
  }

  const candidateText = hadOriginPrefix ? strippedOrigin : cleaned;
  const normalizedCandidate = candidateText.replace(/\s+/g, ' ').trim();
  const candidateLower = normalizedCandidate.toLowerCase();

  // 3. Compound "<Known Facility> <separator> <note>" (longest alias prefix wins)
  let bestPrefix: { aliasKey: string; aliasLen: number; hit: { id: number; name: string }; remainder: string } | null = null;
  for (const [aliasKey, hit] of knownFacilitiesByNorm.entries()) {
    if (!aliasKey || aliasKey.length < 2) continue;
    if (!candidateLower.startsWith(aliasKey)) continue;
    if (candidateLower.length <= aliasKey.length) continue;
    const after = normalizedCandidate.slice(aliasKey.length);
    if (startsWithCommaUsState(after)) continue;
    const sepMatch = after.match(/^(?:\s*[-–—:,;/]\s*|\s*\()(.+)$/);
    if (sepMatch) {
      let rem = sepMatch[1].trim();
      const wasParen = after.trimStart().startsWith('(');
      if (wasParen && rem.endsWith(')')) {
        rem = rem.slice(0, -1).trim();
      }
      if (wasParen && (resolveUsStateCode(rem) !== null || /^[^,()]+,\s*[A-Za-z]{2,}\.?$/.test(rem))) {
        continue;
      }
      if (!bestPrefix || aliasKey.length > bestPrefix.aliasLen) {
        bestPrefix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: rem };
      }
    }
  }
  if (bestPrefix) {
    return {
      came_from: bestPrefix.hit.name,
      came_from_id: bestPrefix.hit.id,
      came_from_note: combineNotes(bestPrefix.remainder),
      matched_key: bestPrefix.aliasKey,
    };
  }

  // 3b. Compound "<note> <separator|from|parens> <Known Facility>" (longest alias suffix wins)
  let bestSuffix: { aliasKey: string; aliasLen: number; hit: { id: number; name: string }; remainder: string } | null = null;
  for (const [aliasKey, hit] of knownFacilitiesByNorm.entries()) {
    if (!aliasKey || aliasKey.length < 2) continue;

    if (candidateLower.endsWith(`(${aliasKey})`) && candidateLower.length > aliasKey.length + 2) {
      const before = normalizedCandidate.slice(0, normalizedCandidate.length - aliasKey.length - 2).replace(/[\s\-–—:,;/]+$/, '').trim();
      if (before && (!bestSuffix || aliasKey.length > bestSuffix.aliasLen)) {
        bestSuffix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: before };
      }
      continue;
    }

    if (!candidateLower.endsWith(aliasKey) || candidateLower.length <= aliasKey.length) continue;
    const beforeRaw = normalizedCandidate.slice(0, normalizedCandidate.length - aliasKey.length);
    const sepSuffixMatch = beforeRaw.match(/^(.+?)(?:\s*[-–—:,;/]\s*|\s+(?:transferred|transfer|came|moved|sent)\s+from\s+)$/i);
    if (sepSuffixMatch) {
      const rem = sepSuffixMatch[1].replace(/[\s\-–—:,;/]+$/, '').trim();
      if (rem && (!bestSuffix || aliasKey.length > bestSuffix.aliasLen)) {
        bestSuffix = { aliasKey, aliasLen: aliasKey.length, hit, remainder: rem };
      }
    }
  }
  if (bestSuffix) {
    return {
      came_from: bestSuffix.hit.name,
      came_from_id: bestSuffix.hit.id,
      came_from_note: combineNotes(bestSuffix.remainder),
      matched_key: bestSuffix.aliasKey,
    };
  }

  // 3c. US "City, ST" / "City ST" / "Facility (ST)" / "Facility (City, ST)"
  const cityState = parseCityStateDestination(normalizedCandidate);
  if (cityState) {
    const cityStateKey = normalizeFacilityAliasKey(cityState.facility);
    const normalizedHit = knownFacilitiesByNorm.get(cityStateKey);
    if (normalizedHit) {
      return {
        came_from: normalizedHit.name,
        came_from_id: normalizedHit.id,
        came_from_note: combineNotes(cityState.remainder),
        matched_key: cityStateKey,
      };
    }
    if (allowAutoFacility) {
      return {
        came_from: cityState.facility,
        came_from_id: undefined,
        came_from_note: combineNotes(cityState.remainder),
      };
    }
  }

  // 3d. Explicit facility-type names (e.g. "Clay County Jail", "Alexandria Staging Facility - 3 days")
  const explicitFac = parseExplicitFacilityDestination(normalizedCandidate);
  if (explicitFac) {
    const facKey = normalizeFacilityAliasKey(explicitFac.facility);
    const normalizedHit = knownFacilitiesByNorm.get(facKey);
    if (normalizedHit) {
      return {
        came_from: normalizedHit.name,
        came_from_id: normalizedHit.id,
        came_from_note: combineNotes(explicitFac.remainder),
        matched_key: facKey,
      };
    }
    if (allowAutoFacility) {
      return {
        came_from: explicitFac.facility,
        came_from_id: undefined,
        came_from_note: combineNotes(explicitFac.remainder),
      };
    }
  }

  // 4. Unrecognized string -> quarantine safely into came_from_note without creating a facility row
  return {
    came_from: undefined,
    came_from_id: undefined,
    came_from_note: combineNotes(cleaned),
  };
}

export function normalizeAgencyName(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const val = String(raw).trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  if (EXCEL_ERROR_RE.test(val) || /^unclear\b/i.test(val) || lower === '0' || lower === 'false' || lower === 'true' || EMPTY_PLACEHOLDER_VALUES.has(lower)) {
    return undefined;
  }
  return val;
}

export function normalizePenpal(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (EXCEL_ERROR_RE.test(trimmed) || /^unclear\b/i.test(trimmed)) return undefined;
  return NEGATIVE_PENPAL_VALUES.has(trimmed.toLowerCase()) ? undefined : trimmed;
}

export function normalizeLocNote(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    EXCEL_ERROR_RE.test(trimmed) ||
    /^unclear\b/i.test(trimmed) ||
    NEGATIVE_PENPAL_VALUES.has(lower) ||
    EMPTY_PLACEHOLDER_VALUES.has(lower)
  ) {
    return undefined;
  }
  return trimmed;
}

export function normalizeHabeasNotes(raw: any): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    EXCEL_ERROR_RE.test(trimmed) ||
    /^unclear\b/i.test(trimmed) ||
    lower === '0' ||
    lower === 'false' ||
    lower === 'true' ||
    EMPTY_PLACEHOLDER_VALUES.has(lower)
  ) {
    return undefined;
  }
  return trimmed;
}

export function normalizeJudgeOrdered(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const val = raw.trim();
  if (!val) return undefined;
  const lVal = val.toLowerCase();

  // Reject unfilled Excel formula flags: A-numbers (D343), "Enter dec date:", "Unclear: ...", FALSE/TRUE, and Excel errors
  if (
    EXCEL_ERROR_RE.test(val) ||
    /^unclear\b/i.test(val) ||
    lVal === 'false' ||
    lVal === 'true' ||
    lVal === '0' ||
    VOLUNTEER_PROMPT_RE.test(val) ||
    NUMERIC_OR_ANUM_RE.test(val)
  ) {
    return undefined;
  }

  if (lVal === 'removal' || lVal.includes('removal') || lVal.includes('expedited') || lVal.includes('reinstatement') || lVal.includes('deport')) {
    return 'Removal';
  }
  if (lVal === 'voldep' || lVal === 'voluntary departure' || lVal.includes('volunt') || lVal.includes('voldep') || lVal.includes('departure')) {
    return 'VolDep';
  }
  if (lVal === 'old eoir' || lVal === 'old-eoir' || lVal === 'old_eoir' || lVal.includes('old eoir')) {
    return 'Old EOIR';
  }
  if (lVal === 'no eoir' || lVal === 'no-eoir' || lVal === 'no_eoir' || lVal.includes('no eoir') || lVal.includes('none recorded')) {
    return 'No EOIR';
  }
  if (lVal === 'none' || lVal === 'n/a' || lVal === 'na' || lVal === '-' || lVal === '--') {
    return undefined;
  }
  if (lVal === 'pending' || lVal.includes('pending') || lVal.includes('continued') || lVal.includes('habeas') || lVal.includes('redetermination')) {
    return 'Pending';
  }
  if (lVal === 'other') {
    return 'Other';
  }

  return 'Other';
}

function sanitizeSimpleField(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || EXCEL_ERROR_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function normalizeSpreadsheetRow(row: Record<string, any>): NormalizedEntity {
  const detainee: ExtractedDetainee = {
    name: sanitizeSimpleField(getField(row, 'name')),
    age: sanitizeSimpleField(getField(row, 'age')),
    race: sanitizeSimpleField(getField(row, 'race')),
    sex: sanitizeSimpleField(getField(row, 'sex')),
    country: normalizeCountry(getField(row, 'country')),
    ice_case_number: normalizeIceCaseNumber(getField(row, 'ice_case_number'))
  };

  const rawBookDate = getField(row, 'book_date_gcj');
  const rawDepartureDate = getField(row, 'departure_date');

  const detention: ExtractedDetention = {
    jacket_number: sanitizeSimpleField(getField(row, 'jacket_number')),
    book_date_gcj: normalizeDateString(rawBookDate) ?? undefined,
    departure_date: normalizeDateString(rawDepartureDate) ?? undefined,
    cell: sanitizeSimpleField(getField(row, 'cell')),
    days_prior_facility: sanitizeSimpleField(getField(row, 'days_prior_facility')),
    came_from: normalizeFacilityName(getField(row, 'came_from')),
    came_from_note: normalizeSentToNote(getField(row, 'came_from_note')),
    sent_to: normalizeFacilityName(getField(row, 'sent_to')),
    exit_outcome: normalizeExitOutcome(getField(row, 'exit_outcome')),
    sent_to_note: normalizeSentToNote(getField(row, 'sent_to_note')),
    delivering_agency: normalizeAgencyName(getField(row, 'delivering_agency'))
  };

  const rawCharges = getField(row, 'charges');
  const charges = rawCharges 
    ? rawCharges.split(/[;\n]/).map(c => c.trim()).filter(c => Boolean(c) && !EXCEL_ERROR_RE.test(c))
    : [];

  const rawJudgeOrdered = getField(row, 'judge_ordered');
  const rawDecisionDate = getField(row, 'decision_date');
  const legal: ExtractedLegal = {
    judge_ordered: normalizeJudgeOrdered(rawJudgeOrdered),
    decision_date: normalizeStrictDateString(rawDecisionDate) ?? undefined
  };

  const habeas: ExtractedHabeas = {
    notes: normalizeHabeasNotes(getField(row, 'habeas_notes'))
  };

  const correspondence: ExtractedCorrespondence = {
    penpal: normalizePenpal(getField(row, 'penpal')),
    penpal_user_id: getField(row, 'penpal_user_id'),
    loc_note: normalizeLocNote(getField(row, 'loc_note'))
  };

  return {
    detainee,
    detention,
    charges,
    legal,
    habeas,
    correspondence,
    rawJson: JSON.stringify(row)
  };
}
