export interface ExtractedDetainee {
  jacket_number?: string;
  name?: string;
  age?: string;
  race?: string;
  sex?: string;
  country?: string;
  ice_case_number?: string;
}

export interface ExtractedDetention {
  book_date_gcj?: string;
  departure_date?: string;
  cell?: string;
  days_prior_facility?: string;
  came_from?: string;
  sent_to?: string;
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
  sent_to: ['sent to', 'sent to note', 'sent to (or note)', 'destination'],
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
  return /^\d{4}-\d{2}-\d{2}$/.test(parsed) ? parsed : null;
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
  let val = String(raw).trim();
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
    jacket_number: sanitizeSimpleField(getField(row, 'jacket_number')),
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
    book_date_gcj: normalizeDateString(rawBookDate) ?? undefined,
    departure_date: normalizeDateString(rawDepartureDate) ?? undefined,
    cell: sanitizeSimpleField(getField(row, 'cell')),
    days_prior_facility: sanitizeSimpleField(getField(row, 'days_prior_facility')),
    came_from: normalizeFacilityName(getField(row, 'came_from')),
    sent_to: normalizeFacilityName(getField(row, 'sent_to')),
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
