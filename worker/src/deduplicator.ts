import { normalizeSpreadsheetRow, normalizeDateString, normalizeStrictDateString, normalizeCountry, normalizeIceCaseNumber, normalizeJudgeOrdered, normalizePenpal, normalizeLocNote, normalizeHabeasNotes, normalizeFacilityName, normalizeAgencyName, normalizeExitOutcome, normalizeSentToNote, normalizeFacilityAliasKey, classifyDestinationText, classifyOriginText, NormalizedEntity, ExtractedDetainee, ExtractedDetention, ExtractedLegal, ExtractedCorrespondence } from './normalizer';
import { resolveLookupIds, loadFacilityAliasMap, lookupId, parseOptionalInt, insertHabeasRecords } from './lookupResolver';

export { normalizeDateString };

export type MatchType =
  | 'EXACT_DUPLICATE'
  | 'STAY_UPDATE'
  | 'REPEAT_BOOKING'
  | 'AMBIGUOUS_MATCH'
  | 'KEY_CONFLICT';

const ALLOWED_MATCH_TYPES = new Set<string>([
  'EXACT_DUPLICATE',
  'STAY_UPDATE',
  'REPEAT_BOOKING',
  'AMBIGUOUS_MATCH',
  'KEY_CONFLICT',
]);

function sanitizeMatchType(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && ALLOWED_MATCH_TYPES.has(raw) ? raw : fallback;
}

export type SuggestedAction = 'skip' | 'merge' | 'create_new';

export interface FieldDiff {
  field: string;
  label: string;
  existing: string | null;
  incoming: string | null;
  status: 'identical' | 'added' | 'changed' | 'removed';
}

export interface ExistingDetaineeRef {
  id: string;
  jacket_number?: string | null; // Derived from latest stay for display compatibility
  name: string | null;
  age: string | null;
  race: string | null;
  sex: string | null;
  country: string | null;
  ice_case_number: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ExistingDetentionRef {
  id: string;
  detainee_id: string;
  jacket_number: string | null;
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  days_in_gcj?: string | null;
  days_prior_facility?: number | string | null;
  came_from?: string | null;
  came_from_note?: string | null;
  sent_to?: string | null;
  exit_outcome?: string | null;
  sent_to_note?: string | null;
  delivering_agency: string | null;
  charges_summary?: string;
  judge_ordered?: string | null;
  decision_date?: string | null;
  habeas_notes?: string | null;
}

export interface ExistingCorrespondenceRef {
  id: number;
  detainee_id: string;
  penpal: string | null;
  loc_note: string | null;
}

export interface FlaggedRecord {
  id: string; // e.g. "review_0"
  rowIndex: number;
  matchType: MatchType;
  severity: 'info' | 'warning' | 'danger';
  reason: string;
  suggestedAction: SuggestedAction;

  existingDetainee: ExistingDetaineeRef;
  existingDetention?: ExistingDetentionRef | null;
  matchedStayId?: string | null; // Set ONLY when incoming stay matches an existing detention stay (null for REPEAT_BOOKING)
  existingCharges: string[];
  existingCorrespondence?: ExistingCorrespondenceRef | null;

  incomingDetainee: ExtractedDetainee;
  incomingDetention: ExtractedDetention;
  incomingCharges: string[];
  incomingLegal: ExtractedLegal;
  incomingHabeas?: { notes?: string };
  incomingCorrespondence: ExtractedCorrespondence;
  rawJson: string;

  diffs: FieldDiff[];
}

export interface CleanRecord {
  rowIndex: number;
  normalized: NormalizedEntity;
  rawJson: string;
}

export interface IngestionAnalysisResult {
  summary: {
    totalRows: number;
    cleanCount: number;
    flaggedCount: number;
    exactDuplicatesCount: number;
    stayUpdatesCount: number;
    repeatBookingsCount: number;
    ambiguousCount: number;
    conflictsCount: number;
  };
  cleanRows: CleanRecord[];
  flaggedItems: FlaggedRecord[];
}

export type ImportRowOutcome =
  | 'CLEAN_INSERTED'
  | 'INTRA_BATCH_MERGED_STAY'
  | 'INTRA_BATCH_REPEAT_STAY'
  | 'CURATED_MERGED_STAY'
  | 'CURATED_REPEAT_STAY'
  | 'CURATED_CREATED_NEW'
  | 'SKIPPED'
  | 'BATCH_INSERTED';

export interface ImportRowReportSnapshot {
  name: string | null;
  age: string | null;
  country: string | null;
  sex: string | null;
  race: string | null;
  ice_case_number: string | null;
  jacket_number: string | null;
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  hasStay?: boolean;
  matchedBatchRowIndex?: number;
}

export interface ImportRowReportData {
  incoming: ImportRowReportSnapshot;
  existing?: ImportRowReportSnapshot | null;
  decision?: {
    action: 'merge' | 'create_new' | 'skip';
    chosenSource: 'existing' | 'incoming' | 'custom';
    hadManualOverrides: boolean;
  };
  fieldChanges: Array<{
    field: string;
    before: string | null;
    after: string | null;
  }>;
}

export interface CuratedDecision {
  id: string; // matches FlaggedRecord.id
  rowIndex: number;
  action: 'merge' | 'create_new' | 'skip';
  chosenSource: 'existing' | 'incoming' | 'custom';
  targetDetaineeId?: string;
  targetDetentionId?: string;
  matchType?: MatchType;
  matchReason?: string;
  detaineeOverrides?: Record<string, string | null>;
  detentionOverrides?: Record<string, string | null>;
  fieldOverrides?: Record<string, string | null>;
  incomingRow: Record<string, any>;
}

export interface ImportManualOverrideAudit {
  rowIndex: number;
  action: 'merge' | 'create_new';
  detaineeId: string;
  detentionId: string | null;
  diffs: Array<{
    field: string;
    before: string | null;
    after: string | null;
  }>;
}

export interface IngestionCommitPayload {
  category: string;
  cleanRows: Array<{
    rowIndex: number;
    normalized: NormalizedEntity;
    rawJson: string;
  }>;
  curatedDecisions: CuratedDecision[];
}

export interface IngestionCommitResult {
  success: boolean;
  importRunId: string;
  insertedDetainees: number;
  updatedDetainees: number;
  insertedDetentions: number;
  updatedDetentions: number;
  skippedRows: number;
  totalProcessed: number;
  manualOverrideRecordsCount: number;
  manualOverrideFieldsCount: number;
  appliedOverrides: ImportManualOverrideAudit[];
  autoLinkedPenpalMatches: number;
}

// ---------------------------------------------------------------------------
// Normalization Helpers (normalizeDateString re-exported from ./normalizer)
// ---------------------------------------------------------------------------

export function normalizeIdentifier(val: any): string | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim().toUpperCase();
  return str.length > 0 ? str : null;
}

export function normalizeIceKey(val: any): string | null {
  if (val === undefined || val === null) return null;
  const cleaned = String(val)
    .trim()
    .toUpperCase()
    .replace(/[\s#-]+/g, '')
    .replace(/^A+(?=\d)/, '');
  return cleaned.length > 0 ? cleaned : null;
}

function isReliableIceKey(iceKey: string | null): boolean {
  if (!iceKey) return false;
  const digits = iceKey.replace(/\D/g, '');
  return digits.length >= 7;
}

export function normalizeName(val: any): string | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim().toLowerCase().replace(/\s+/g, ' ');
  return str.length > 0 ? str : null;
}

/**
 * Canonical name key that strips accents/punctuation and normalizes "LAST, FIRST" -> "FIRST LAST".
 */
export function canonicalNameKey(val: any): string | null {
  const base = normalizeName(val);
  if (!base || base === 'unknown') return null;
  const ascii = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (ascii.includes(',')) {
    const parts = ascii.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      return `${parts[1]} ${parts[0]}`.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() || null;
    }
  }
  return ascii.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() || null;
}

/**
 * Strict full-name compatibility check preventing merges between different people
 * (e.g., rejects "MARIA GARCIA" vs "JOSE GARCIA" or "CARLOS GOMEZ" vs "PEDRO MARTINEZ",
 * while allowing "PEREZ, JUAN" <-> "JUAN PEREZ", "JUAN PEREZ" <-> "JUAN CARLOS PEREZ", and "J. PEREZ" <-> "JUAN PEREZ").
 */
export function areNamesCompatible(nameA?: string | null, nameB?: string | null): boolean {
  const canonA = canonicalNameKey(nameA);
  const canonB = canonicalNameKey(nameB);
  if (!canonA || !canonB) return false;
  if (canonA === canonB) return true;

  const tokensA = canonA.split(' ').filter(Boolean);
  const tokensB = canonB.split(' ').filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);

  // At least 2 shared multi-char tokens (e.g. "JUAN CARLOS PEREZ" vs "JUAN PEREZ LOPEZ")
  const sharedMulti = Array.from(setA).filter((t) => t.length >= 2 && setB.has(t));
  if (sharedMulti.length >= 2) return true;

  // Shorter name's tokens are all accounted for in the longer name (supporting 1-letter initials)
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
  if (shorter.length >= 2 && sharedMulti.length >= 1) {
    const allMatched = shorter.every((tok) => {
      if (tok.length === 1) {
        return longer.some((lt) => lt.startsWith(tok));
      }
      return longer.includes(tok);
    });
    if (allMatched) return true;
  }

  return false;
}

const OPEN_STAY_EXCEL_ERROR_RE = /^#(REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)$/i;

export function isStayOpen(departureDate?: string | null): boolean {
  if (departureDate === undefined || departureDate === null) return true;
  const trimmed = String(departureDate).trim();
  if (!trimmed || OPEN_STAY_EXCEL_ERROR_RE.test(trimmed)) return true;
  const t = trimmed.toLowerCase();
  return (
    t === 'present' ||
    t === 'today' ||
    t === 'ongoing' ||
    t === 'in custody' ||
    t === 'in custody (present)' ||
    t === 'still in custody' ||
    t === 'currently in custody' ||
    t === 'in-custody' ||
    t === 'detained' ||
    t === 'still here' ||
    t === 'active' ||
    t === 'current' ||
    t === 'n/a' ||
    t === 'na' ||
    t === 'none' ||
    t === '-' ||
    t === '--' ||
    t === 'null'
  );
}

export function parseValidAge(val?: string | number | null): number | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim();
  if (!/^\d{1,3}(?:\.0+)?$/.test(str)) return null;
  const parsed = Math.trunc(Number(str));
  return parsed >= 1 && parsed <= 115 ? parsed : null;
}

function parseIsoDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const datePart = /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : normalizeDateString(trimmed);
  if (!datePart || !/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
  const ms = Date.parse(`${datePart}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export interface AgeCompatibilityResult {
  compatible: boolean;
  reason?: string;
}

/**
 * Time-aware age compatibility check for name-based (non-ICE-A#) matching:
 * - Current-custody / open stay (< 1 year since last update): allows at most a 1-year difference
 *   (covers birthday bumps while preventing distinct same-name people from merging).
 * - Multi-year open stays: scales allowance by elapsed years since last update.
 * - Departed prior stays (returning detainee / repeat booking): compares actual age change
 *   against signed elapsed years between stays with a ±2-year cushion for birthday timing/rounding.
 */
export function isDepartedBeforeOpenStay(
  openStayBookDate?: string | null,
  incomingDepartDate?: string | null
): boolean {
  if (isStayOpen(incomingDepartDate)) return false;
  const openBookMs = parseIsoDateMs(openStayBookDate);
  const inDepartMs = parseIsoDateMs(incomingDepartDate);
  return openBookMs !== null && inDepartMs !== null && inDepartMs < openBookMs;
}

export function checkAgeCompatibility(
  existingAgeRaw: string | number | null | undefined,
  existingUpdatedAt: string | null | undefined,
  existingStays: Array<{ book_date_gcj?: string | null; departure_date?: string | null }>,
  incomingAgeRaw: string | number | null | undefined,
  incomingBookDate: string | null | undefined,
  incomingDepartDate: string | null | undefined,
  todayIso: string
): AgeCompatibilityResult {
  const existingAge = parseValidAge(existingAgeRaw);
  const incomingAge = parseValidAge(incomingAgeRaw);
  if (existingAge === null || incomingAge === null) {
    return { compatible: true };
  }

  const openStay = existingStays.find((s) => isStayOpen(s.departure_date)) || null;
  if (openStay) {
    // Older back-imported departed stay (departed strictly before the active stay was booked):
    // evaluate age difference against signed elapsed years back to that historical stay.
    if (isDepartedBeforeOpenStay(openStay.book_date_gcj, incomingDepartDate)) {
      const refMs = parseIsoDateMs(existingUpdatedAt) ?? parseIsoDateMs(openStay.book_date_gcj);
      const targetMs = parseIsoDateMs(incomingDepartDate) ?? parseIsoDateMs(incomingBookDate);
      if (refMs !== null && targetMs !== null) {
        const elapsedYears = (targetMs - refMs) / MS_PER_YEAR;
        const actualDelta = incomingAge - existingAge;
        const discrepancy = Math.abs(actualDelta - elapsedYears);
        if (discrepancy > 2) {
          const roundedElapsed = Math.round(Math.abs(elapsedYears) * 10) / 10;
          return {
            compatible: false,
            reason: `incoming Age (${incomingAge}) conflicts with existing Age (${existingAge}) given ${roundedElapsed} yr(s) prior between stays`
          };
        }
        return { compatible: true };
      }
    }

    const refMs = parseIsoDateMs(existingUpdatedAt) ?? parseIsoDateMs(openStay.book_date_gcj);
    const targetMs = parseIsoDateMs(todayIso);
    let maxDiff = 1;
    if (refMs !== null && targetMs !== null) {
      const elapsedYears = Math.abs(targetMs - refMs) / MS_PER_YEAR;
      maxDiff = elapsedYears < 1 ? 1 : Math.ceil(elapsedYears) + 1;
    }
    const diff = Math.abs(incomingAge - existingAge);
    if (diff > maxDiff) {
      return {
        compatible: false,
        reason: `incoming Age (${incomingAge}) conflicts with existing Age (${existingAge}) for an active custody stay (max allowed difference: ${maxDiff} yr${maxDiff === 1 ? '' : 's'})`
      };
    }
    return { compatible: true };
  }

  // All prior stays are departed (potential returning detainee / repeat booking)
  let latestPriorMs: number | null = null;
  for (const s of existingStays) {
    const stayMs = parseIsoDateMs(s.departure_date) ?? parseIsoDateMs(s.book_date_gcj);
    if (stayMs !== null && (latestPriorMs === null || stayMs > latestPriorMs)) {
      latestPriorMs = stayMs;
    }
  }
  const refMs = latestPriorMs ?? parseIsoDateMs(existingUpdatedAt);
  const targetMs =
    parseIsoDateMs(incomingBookDate) ?? parseIsoDateMs(incomingDepartDate) ?? parseIsoDateMs(todayIso);

  if (refMs !== null && targetMs !== null) {
    const elapsedYears = (targetMs - refMs) / MS_PER_YEAR;
    const actualDelta = incomingAge - existingAge;
    const discrepancy = Math.abs(actualDelta - elapsedYears);
    if (discrepancy > 2) {
      const roundedElapsed = Math.round(elapsedYears * 10) / 10;
      return {
        compatible: false,
        reason: `incoming Age (${incomingAge}) conflicts with existing Age (${existingAge}) given ${roundedElapsed >= 0 ? `${roundedElapsed} yr(s)` : `${Math.abs(roundedElapsed)} yr(s) prior`} between stays`
      };
    }
    return { compatible: true };
  }

  if (Math.abs(incomingAge - existingAge) > 2) {
    return {
      compatible: false,
      reason: `incoming Age (${incomingAge}) conflicts with existing Age (${existingAge})`
    };
  }
  return { compatible: true };
}

export interface ConcurrentCustodyConflictResult {
  conflict: boolean;
  reason?: string;
}

/**
 * Enforces the domain invariant: one person can never be in custody at the same time twice.
 * Applies when BOTH the existing detainee has an active (open) stay AND the incoming record is
 * currently in custody:
 * - Different non-empty Jacket Numbers while both are currently in custody -> conflict.
 * - Within the same uploaded file (`sameFile = true`), two open stays with different non-empty
 *   booking dates -> conflict.
 * Prior completed stays (with a departure_date) never trigger this check, preserving repeat bookings.
 */
export function checkConcurrentCustodyConflict(params: {
  existingJacket?: string | null;
  existingStays: Array<{ jacket_number?: string | null; book_date_gcj?: string | null; departure_date?: string | null }>;
  incomingJacket?: string | null;
  incomingBookDate?: string | null;
  incomingDepartureDate?: string | null;
  sameFile?: boolean;
}): ConcurrentCustodyConflictResult {
  if (!isStayOpen(params.incomingDepartureDate)) {
    return { conflict: false };
  }
  const openStay = params.existingStays.find((s) => isStayOpen(s.departure_date));
  if (!openStay) {
    return { conflict: false };
  }

  const exJacket = normalizeIdentifier(openStay.jacket_number ?? params.existingJacket);
  const inJacket = normalizeIdentifier(params.incomingJacket);
  if (exJacket && inJacket && exJacket !== inJacket) {
    return {
      conflict: true,
      reason: `both records are currently in custody with different Jacket Numbers (existing: ${exJacket}, incoming: ${inJacket}) — one person cannot be in custody twice simultaneously`
    };
  }

  if (params.sameFile) {
    const exBook = openStay.book_date_gcj ? normalizeDateString(openStay.book_date_gcj) : null;
    const inBook = params.incomingBookDate ? normalizeDateString(params.incomingBookDate) : null;
    if (exBook && inBook && exBook !== inBook) {
      return {
        conflict: true,
        reason: `both rows in this upload are currently in custody with different Booking Dates (existing: ${exBook}, incoming: ${inBook}) — one person cannot hold two concurrent open stays`
      };
    }
  }

  return { conflict: false };
}

// ---------------------------------------------------------------------------
// Diff Calculation
// ---------------------------------------------------------------------------

function computeFieldDiffs(
  existingDetainee: ExistingDetaineeRef | null,
  existingDetention: ExistingDetentionRef | null,
  existingCharges: string[],
  existingCorrespondence: ExistingCorrespondenceRef | null,
  incomingDetainee: ExtractedDetainee,
  incomingDetention: ExtractedDetention,
  incomingCharges: string[],
  incomingLegal: ExtractedLegal,
  incomingHabeasNotes: string | undefined,
  incomingCorrespondence: ExtractedCorrespondence
): FieldDiff[] {
  const diffs: FieldDiff[] = [];

  function addField(field: string, label: string, existingVal: any, incomingVal: any) {
    const exStr = existingVal !== null && existingVal !== undefined && String(existingVal).trim() !== ''
      ? String(existingVal).trim()
      : null;
    const inStr = incomingVal !== null && incomingVal !== undefined && String(incomingVal).trim() !== ''
      ? String(incomingVal).trim()
      : null;

    let status: 'identical' | 'added' | 'changed' | 'removed' = 'identical';
    if (!exStr && !inStr) {
      status = 'identical';
    } else if (!exStr && inStr) {
      status = 'added';
    } else if (exStr && !inStr) {
      status = 'removed';
    } else if (exStr?.toLowerCase() !== inStr?.toLowerCase()) {
      status = 'changed';
    } else {
      status = 'identical';
    }

    diffs.push({
      field,
      label,
      existing: exStr,
      incoming: inStr,
      status
    });
  }

  addField('name', 'Full Name', existingDetainee?.name, incomingDetainee.name);
  addField('ice_case_number', 'ICE A# / Case #', existingDetainee?.ice_case_number, incomingDetainee.ice_case_number);
  addField('age', 'Age', existingDetainee?.age, incomingDetainee.age);
  addField('race', 'Race', existingDetainee?.race, incomingDetainee.race);
  addField('sex', 'Sex / Gender', existingDetainee?.sex, incomingDetainee.sex);
  addField('country', 'Country of Origin', existingDetainee?.country, incomingDetainee.country);

  addField('jacket_number', 'Jacket Number', existingDetention?.jacket_number, incomingDetention.jacket_number);
  addField('book_date_gcj', 'Booking Date', existingDetention?.book_date_gcj, incomingDetention.book_date_gcj);
  addField('departure_date', 'Departure Date', existingDetention?.departure_date, incomingDetention.departure_date);
  addField('days_prior_facility', 'Days Prior Facility', existingDetention?.days_prior_facility, incomingDetention.days_prior_facility);
  addField('cell', 'Cell / Pod', existingDetention?.cell, incomingDetention.cell);
  addField('came_from', 'Came From', existingDetention?.came_from, incomingDetention.came_from);
  addField('came_from_note', 'Origin Note', existingDetention?.came_from_note, incomingDetention.came_from_note);
  addField('exit_outcome', 'Exit Outcome', existingDetention?.exit_outcome, incomingDetention.exit_outcome);
  addField('sent_to', 'Sent To Facility', existingDetention?.sent_to, incomingDetention.sent_to);
  addField('sent_to_note', 'Destination Note', existingDetention?.sent_to_note, incomingDetention.sent_to_note);
  addField('delivering_agency', 'Delivering Agency', existingDetention?.delivering_agency, incomingDetention.delivering_agency);

  // Compare charges list
  const exChargesSorted = [...existingCharges].sort().join('; ');
  const inChargesSorted = [...incomingCharges].sort().join('; ');
  addField('charges', 'Charges', exChargesSorted || null, inChargesSorted || null);

  // Legal proceedings & habeas
  addField('judge_ordered', 'Judge Ordered', existingDetention?.judge_ordered, incomingLegal?.judge_ordered);
  addField('decision_date', 'Decision Date', existingDetention?.decision_date, incomingLegal?.decision_date);
  addField('habeas_notes', 'Habeas Notes', existingDetention?.habeas_notes, incomingHabeasNotes);

  // Correspondence (Active Penpal & LocNote / Former Penpal)
  addField('penpal', 'Active Penpal', existingCorrespondence?.penpal, incomingCorrespondence?.penpal);
  addField('loc_note', 'LocNote / Former Penpal', existingCorrespondence?.loc_note, incomingCorrespondence?.loc_note);

  return diffs;
}

// ---------------------------------------------------------------------------
// DB Pre-fetch Queries
// ---------------------------------------------------------------------------

async function fetchCandidateDetainees(
  db: D1Database,
  iceNumbers: string[],
  names: string[],
  activeCustodyJackets: string[] = []
): Promise<ExistingDetaineeRef[]> {
  const candidates: ExistingDetaineeRef[] = [];
  const CHUNK = 30;

  // Query by reliable 7+ digit ICE A# (stripped of dashes, spaces, '#', and leading 'A')
  const normIceKeys = Array.from(
    new Set(
      iceNumbers
        .map((ic) => normalizeIceKey(ic))
        .filter((k): k is string => isReliableIceKey(k))
    )
  );
  for (let i = 0; i < normIceKeys.length; i += CHUNK) {
    const chunk = normIceKeys.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT * FROM detainees WHERE LTRIM(REPLACE(REPLACE(REPLACE(UPPER(TRIM(ice_case_number)), '-', ''), ' ', ''), '#', ''), 'A') IN (${placeholders})`)
      .bind(...chunk)
      .all();
    if (res.results) candidates.push(...(res.results as any[]));
  }

  // Query by Jacket # STRICTLY for currently-in-custody (open) stays.
  // While historical Jacket #s may be recycled after departure, two people cannot share the
  // same Jacket # while both are currently in custody simultaneously.
  const normActiveJackets = Array.from(
    new Set(
      activeCustodyJackets
        .map((j) => normalizeIdentifier(j))
        .filter((k): k is string => Boolean(k))
    )
  );
  for (let i = 0; i < normActiveJackets.length; i += CHUNK) {
    const chunk = normActiveJackets.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`
        SELECT DISTINCT d.*
        FROM detainees d
        INNER JOIN detentions dt ON dt.detainee_id = d.id
        WHERE UPPER(TRIM(dt.jacket_number)) IN (${placeholders})
          AND (
            dt.departure_date IS NULL
            OR TRIM(dt.departure_date) = ''
            OR LOWER(TRIM(dt.departure_date)) IN (
              'present', 'today', 'ongoing', 'in custody', 'in custody (present)',
              'still in custody', 'currently in custody', 'in-custody',
              'detained', 'still here', 'active', 'current',
              'n/a', 'na', 'none', '-', '--', 'null'
            )
            OR TRIM(dt.departure_date) LIKE '#%'
          )
      `)
      .bind(...chunk)
      .all();
    if (res.results) candidates.push(...(res.results as any[]));
  }

  // Query by Names (raw lowercased + "LAST, FIRST" / "FIRST LAST" / 3-token variants)
  const nameVariants = new Set<string>();
  for (const rawName of names) {
    const n = normalizeName(rawName);
    if (!n || n === 'unknown') continue;
    nameVariants.add(n);
    const canon = canonicalNameKey(n);
    if (canon) nameVariants.add(canon);
    if (!n.includes(',')) {
      const tokens = n.split(' ').filter(Boolean);
      if (tokens.length === 2) {
        nameVariants.add(`${tokens[1]}, ${tokens[0]}`);
      } else if (tokens.length === 3) {
        nameVariants.add(`${tokens[2]}, ${tokens[0]} ${tokens[1]}`);
        nameVariants.add(`${tokens[1]} ${tokens[2]}, ${tokens[0]}`);
      }
    }
  }
  const nameList = Array.from(nameVariants);
  for (let i = 0; i < nameList.length; i += CHUNK) {
    const chunk = nameList.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT * FROM detainees WHERE LOWER(TRIM(name)) IN (${placeholders})`)
      .bind(...chunk)
      .all();
    if (res.results) candidates.push(...(res.results as any[]));
  }

  // Deduplicate by ID
  const map = new Map<string, ExistingDetaineeRef>();
  for (const c of candidates) {
    if (c && c.id && !map.has(c.id)) {
      map.set(c.id, c);
    }
  }

  return Array.from(map.values());
}

async function fetchCandidateDetentions(
  db: D1Database,
  detaineeIds: string[]
): Promise<ExistingDetentionRef[]> {
  if (detaineeIds.length === 0) return [];
  const detentions: ExistingDetentionRef[] = [];
  const CHUNK = 30;

  for (let i = 0; i < detaineeIds.length; i += CHUNK) {
    const chunk = detaineeIds.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`
        SELECT d.id, d.detainee_id, d.jacket_number, d.book_date_gcj, d.departure_date, d.cell, d.days_prior_facility,
               f_from.name AS came_from,
               d.came_from_note,
               f_to.name AS sent_to,
               d.exit_outcome,
               d.sent_to_note,
               a.name AS delivering_agency,
               GROUP_CONCAT(c.charge_description, ' ;; ') AS charges_summary,
               (SELECT lp.judge_ordered FROM legal_proceedings lp WHERE lp.detention_id = d.id LIMIT 1) AS judge_ordered,
               (SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = d.id LIMIT 1) AS decision_date,
               (SELECT h.notes FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = d.id AND h.notes IS NOT NULL LIMIT 1) AS habeas_notes
        FROM detentions d
        LEFT JOIN facilities f_from ON f_from.id = d.came_from
        LEFT JOIN facilities f_to ON f_to.id = d.sent_to
        LEFT JOIN agencies a ON a.id = d.delivering_agency
        LEFT JOIN charges c ON c.detention_id = d.id
        WHERE d.detainee_id IN (${placeholders})
        GROUP BY d.id
        ORDER BY d.book_date_gcj DESC
      `)
      .bind(...chunk)
      .all();
    if (res.results) detentions.push(...(res.results as any[]));
  }

  return detentions;
}

async function fetchCandidateCorrespondence(
  db: D1Database,
  detaineeIds: string[]
): Promise<Map<string, ExistingCorrespondenceRef>> {
  const map = new Map<string, ExistingCorrespondenceRef>();
  if (detaineeIds.length === 0) return map;
  const CHUNK = 30;

  for (let i = 0; i < detaineeIds.length; i += CHUNK) {
    const chunk = detaineeIds.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`
        SELECT id, detainee_id, penpal, loc_note
        FROM correspondence
        WHERE detainee_id IN (${placeholders})
          AND COALESCE(is_active, 1) = 1
        ORDER BY id DESC
      `)
      .bind(...chunk)
      .all<ExistingCorrespondenceRef>();
    for (const row of res.results || []) {
      if (row && row.detainee_id && !map.has(row.detainee_id)) {
        map.set(row.detainee_id, row);
      }
    }
  }

  return map;
}

// ---------------------------------------------------------------------------
// Main Analysis Pipeline
// ---------------------------------------------------------------------------

export async function analyzeSpreadsheetRows(
  db: D1Database,
  category: string,
  rawRows: any[]
): Promise<IngestionAnalysisResult> {
  const normalizedRows: { index: number; entity: NormalizedEntity; rawJson: string }[] = [];
  const iceSet = new Set<string>();
  const namesSet = new Set<string>();
  const activeCustodyJacketsSet = new Set<string>();
  const facilityAliasMap = await loadFacilityAliasMap(db);

  // 1. In-batch normalization and key collection
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const entity = normalizeSpreadsheetRow(row);

    // Classify origin (came_from / came_from_note) and destination (exit_outcome / sent_to / sent_to_note)
    if (category === 'manual_entry') {
      // Manual Entry already captures facilities and notes in separate explicit inputs.
      // Canonicalize any known facility/alias without swallowing a newly entered facility name into notes.
      if (entity.detention.came_from) {
        const originHit = facilityAliasMap.get(normalizeFacilityAliasKey(entity.detention.came_from));
        if (originHit) entity.detention.came_from = originHit.name;
      }
      entity.detention.came_from_note = normalizeSentToNote(entity.detention.came_from_note);
      if (entity.detention.sent_to) {
        const hit = facilityAliasMap.get(normalizeFacilityAliasKey(entity.detention.sent_to));
        if (hit) entity.detention.sent_to = hit.name;
        if (!entity.detention.exit_outcome) entity.detention.exit_outcome = 'Transferred';
      }
      entity.detention.exit_outcome = normalizeExitOutcome(entity.detention.exit_outcome);
      entity.detention.sent_to_note = normalizeSentToNote(entity.detention.sent_to_note);
    } else {
      const origin = classifyOriginText(
        entity.detention.came_from,
        facilityAliasMap,
        entity.detention.came_from_note
      );
      entity.detention.came_from = origin.came_from;
      entity.detention.came_from_note = origin.came_from_note;

      const dest = classifyDestinationText(
        entity.detention.sent_to,
        facilityAliasMap,
        entity.detention.exit_outcome,
        entity.detention.sent_to_note
      );
      entity.detention.exit_outcome = dest.exit_outcome;
      entity.detention.sent_to = dest.sent_to;
      entity.detention.sent_to_note = dest.sent_to_note;
    }

    // Normalize date fields in entity
    if (entity.detention.book_date_gcj) {
      entity.detention.book_date_gcj = normalizeDateString(entity.detention.book_date_gcj) || entity.detention.book_date_gcj;
    }
    if (entity.detention.departure_date) {
      entity.detention.departure_date = normalizeDateString(entity.detention.departure_date) || entity.detention.departure_date;
    }

    normalizedRows.push({
      index: i,
      entity,
      rawJson: JSON.stringify(row)
    });

    if (entity.detainee.ice_case_number) {
      iceSet.add(entity.detainee.ice_case_number.trim());
    }
    if (entity.detainee.name) {
      namesSet.add(entity.detainee.name.trim().toLowerCase());
    }
    if (entity.detention.jacket_number && isStayOpen(entity.detention.departure_date)) {
      activeCustodyJacketsSet.add(entity.detention.jacket_number.trim());
    }
  }

  // 2. Pre-fetch existing candidates from D1 (by ICE A#, Full Name, and currently-in-custody Jacket #)
  const candidateDetainees = await fetchCandidateDetainees(
    db,
    Array.from(iceSet),
    Array.from(namesSet),
    Array.from(activeCustodyJacketsSet)
  );

  const candidateDetaineeIds = candidateDetainees.map(d => d.id);
  const [candidateDetentions, correspondenceByDetainee] = await Promise.all([
    fetchCandidateDetentions(db, candidateDetaineeIds),
    fetchCandidateCorrespondence(db, candidateDetaineeIds)
  ]);

  // Index detentions by detainee_id
  const detentionsByDetainee = new Map<string, ExistingDetentionRef[]>();
  for (const d of candidateDetentions) {
    const list = detentionsByDetainee.get(d.detainee_id) || [];
    list.push(d);
    detentionsByDetainee.set(d.detainee_id, list);
  }

  // Index candidates in O(1) lookup maps:
  // - byIce: reliable 7+ digit ICE A#
  // - byActiveJacket: Jacket # for detainees who CURRENTLY have an open in-custody stay
  //   (two people cannot share the same Jacket # while both are simultaneously in custody)
  // - byCanonName: Canonical Full Name
  const byIce = new Map<string, ExistingDetaineeRef[]>();
  const byActiveJacket = new Map<string, ExistingDetaineeRef[]>();
  const byCanonName = new Map<string, ExistingDetaineeRef[]>();

  for (const cd of candidateDetainees) {
    const ic = normalizeIceKey(cd.ice_case_number);
    if (isReliableIceKey(ic) && ic) {
      const list = byIce.get(ic) || [];
      list.push(cd);
      byIce.set(ic, list);
    }

    const stays = detentionsByDetainee.get(cd.id) || [];
    // Populate derived latest-stay jacket_number on ExistingDetaineeRef for UI summary display
    cd.jacket_number = stays.find((s) => s.jacket_number)?.jacket_number ?? null;
    for (const st of stays) {
      if (!isStayOpen(st.departure_date)) continue;
      const jk = normalizeIdentifier(st.jacket_number);
      if (!jk) continue;
      const list = byActiveJacket.get(jk) || [];
      if (!list.some((x) => x.id === cd.id)) {
        list.push(cd);
        byActiveJacket.set(jk, list);
      }
    }

    const cn = canonicalNameKey(cd.name);
    if (cn) {
      const list = byCanonName.get(cn) || [];
      list.push(cd);
      byCanonName.set(cn, list);
    }
  }

  const todayIso = new Date().toISOString().split('T')[0];

  // 3. Evaluate each incoming row against candidates & batch history
  const cleanRows: CleanRecord[] = [];
  const flaggedItems: FlaggedRecord[] = [];

  let exactDuplicatesCount = 0;
  let stayUpdatesCount = 0;
  let repeatBookingsCount = 0;
  let ambiguousCount = 0;
  let conflictsCount = 0;

  for (const item of normalizedRows) {
    const { index, entity, rawJson } = item;
    const { detainee, detention, charges, legal, habeas, correspondence } = entity;

    const normJacket = normalizeIdentifier(detention.jacket_number);
    const normIce = normalizeIceKey(detainee.ice_case_number);
    const reliableIce = isReliableIceKey(normIce) ? normIce : null;
    const canonName = canonicalNameKey(detainee.name);
    const normCountry = normalizeName(detainee.country);

    // Primary uniqueness rules:
    //  1. Reliable 7+ digit ICE A# + compatible Full Name
    //  1.5. Active-Custody Jacket # (when BOTH existing and incoming are currently in custody,
    //       the same Jacket # cannot belong to two different people — catches country/A#/name-order updates)
    //  2. Canonical Full Name (+ compatible country, concurrent-custody, age, & non-conflicting ICE A#)
    let matchedDetainee: ExistingDetaineeRef | null = null;
    let matchQuality:
      | 'ice_name'
      | 'active_jacket_name'
      | 'name_country'
      | 'name_only'
      | 'ice_conflict'
      | 'active_jacket_conflict'
      | 'age_conflict'
      | 'concurrent_custody_conflict'
      | null = null;
    let isConflict = false;
    let conflictReasonDetail: string | null = null;

    // 1. Priority: Reliable 7+ digit ICE A#
    if (reliableIce) {
      const iceCandidates = byIce.get(reliableIce) || [];
      const nameMatched = iceCandidates.find((cd) => areNamesCompatible(detainee.name, cd.name));
      if (nameMatched) {
        matchedDetainee = nameMatched;
        matchQuality = 'ice_name';
      } else if (iceCandidates.length > 0) {
        // Same A# but incompatible Full Name -> flag KEY_CONFLICT (create_new), never silently merge different people
        matchedDetainee = iceCandidates[0];
        matchQuality = 'ice_conflict';
        isConflict = true;
      }
    }

    // 1.5. Active-Custody Jacket # Invariant: two people CANNOT share the same Jacket # while BOTH are currently in custody
    if (!matchedDetainee && normJacket && isStayOpen(detention.departure_date)) {
      const activeJacketCandidates = byActiveJacket.get(normJacket) || [];
      if (activeJacketCandidates.length > 0) {
        const nameMatched = activeJacketCandidates.find((cd) => areNamesCompatible(detainee.name, cd.name));
        if (nameMatched) {
          const cdIce = normalizeIceKey(nameMatched.ice_case_number);
          if (reliableIce && isReliableIceKey(cdIce) && reliableIce !== cdIce) {
            matchedDetainee = nameMatched;
            matchQuality = 'active_jacket_conflict';
            conflictReasonDetail = `both records are currently in custody with the exact same Jacket # (${normJacket}) and matching name, but different ICE A#s (existing: ${nameMatched.ice_case_number}, incoming: ${detainee.ice_case_number})`;
            isConflict = true;
          } else {
            matchedDetainee = nameMatched;
            matchQuality = 'active_jacket_name';
          }
        } else {
          // Same active-custody Jacket # with a different Name -> flag KEY_CONFLICT for review (never silently insert a duplicate active jacket)
          matchedDetainee = activeJacketCandidates[0];
          matchQuality = 'active_jacket_conflict';
          conflictReasonDetail = `both records are currently in custody with the exact same Jacket # (${normJacket}), but incoming Name "${detainee.name || 'UNKNOWN'}" differs from existing Name "${matchedDetainee.name || 'UNKNOWN'}"`;
          isConflict = true;
        }
      }
    }

    // 2. Canonical Full Name (+ compatible country, concurrent-custody, age, & non-conflicting ICE A#)
    if (!matchedDetainee && canonName) {
      const nameCandidates = byCanonName.get(canonName) || [];
      const baseCompatible = nameCandidates.filter((cd) => {
        const cdIce = normalizeIceKey(cd.ice_case_number);
        const cdCountry = normalizeName(cd.country);
        // Never merge two people with DIFFERENT reliable ICE A#s
        if (reliableIce && isReliableIceKey(cdIce) && reliableIce !== cdIce) return false;
        // Never merge two people with DIFFERENT non-empty countries
        if (normCountry && cdCountry && normCountry !== cdCountry) return false;
        return true;
      });

      const compatibleCandidates: ExistingDetaineeRef[] = [];
      const candidateConflicts: Array<{
        detainee: ExistingDetaineeRef;
        kind: 'age_conflict' | 'concurrent_custody_conflict';
        reason: string;
      }> = [];
      for (const cd of baseCompatible) {
        const cdStays = detentionsByDetainee.get(cd.id) || [];
        const custodyConflict = checkConcurrentCustodyConflict({
          existingStays: cdStays,
          incomingJacket: detention.jacket_number,
          incomingBookDate: detention.book_date_gcj,
          incomingDepartureDate: detention.departure_date,
          sameFile: false,
        });
        if (custodyConflict.conflict) {
          candidateConflicts.push({
            detainee: cd,
            kind: 'concurrent_custody_conflict',
            reason: custodyConflict.reason!,
          });
          continue;
        }
        const ageCheck = checkAgeCompatibility(
          cd.age,
          cd.updated_at,
          cdStays,
          detainee.age,
          detention.book_date_gcj,
          detention.departure_date,
          todayIso
        );
        if (ageCheck.compatible) {
          compatibleCandidates.push(cd);
        } else {
          candidateConflicts.push({ detainee: cd, kind: 'age_conflict', reason: ageCheck.reason! });
        }
      }

      if (compatibleCandidates.length === 1) {
        matchedDetainee = compatibleCandidates[0];
      } else if (compatibleCandidates.length > 1 && normJacket) {
        // Use Jacket # strictly as a tie-breaker when multiple DB detainees share the exact same Full Name & compatible age
        const jacketTieBreak = compatibleCandidates.find((cd) =>
          (detentionsByDetainee.get(cd.id) || []).some((s) => normalizeIdentifier(s.jacket_number) === normJacket)
        );
        if (jacketTieBreak) matchedDetainee = jacketTieBreak;
      } else if (compatibleCandidates.length === 0 && candidateConflicts.length > 0) {
        // Same Name (+ compatible country / no conflicting ICE A#) exists in DB, but concurrent-custody jacket or age conflicts ->
        // flag KEY_CONFLICT defaulting to Create Separate Person so analysts can review & catch typos.
        const preferredConflict =
          (normJacket
            ? candidateConflicts.find((c) =>
                (detentionsByDetainee.get(c.detainee.id) || []).some(
                  (s) => normalizeIdentifier(s.jacket_number) === normJacket
                )
              )
            : undefined) || candidateConflicts[0];
        matchedDetainee = preferredConflict.detainee;
        conflictReasonDetail = preferredConflict.reason;
        matchQuality = preferredConflict.kind;
        isConflict = true;
      }

      if (matchedDetainee && !isConflict) {
        const cdCountry = normalizeName(matchedDetainee.country);
        matchQuality = normCountry && cdCountry && normCountry === cdCountry ? 'name_country' : 'name_only';
      }
    }

    // No match found -> Clean new record
    if (!matchedDetainee) {
      cleanRows.push({
        rowIndex: index,
        normalized: entity,
        rawJson
      });
      continue;
    }

    // A match exists! Analyze match characteristics
    const existingStays = detentionsByDetainee.get(matchedDetainee.id) || [];
    const incomingBookDate = detention.book_date_gcj ? normalizeDateString(detention.book_date_gcj) : null;
    const incomingDepartDate = detention.departure_date ? normalizeDateString(detention.departure_date) : null;

    // Determine whether this incoming row updates an existing stay or represents a separate stay:
    //  1. Exact book_date_gcj match
    //  2. Detainee currently has an OPEN stay (no departure_date) — UNLESS incoming has a departure_date
    //     strictly earlier than the open stay's book_date_gcj (which is an older historical stay and must
    //     never close or overwrite the newer current-custody stay)
    //  3. Existing stay with blank book_date_gcj (e.g. previously stripped =TODAY() arrival date) -> backfill that stay
    //  4. Exact non-empty departure_date match (corrected arrival date on an already-departed stay)
    // Preserve matchedStayId on age/concurrent-custody conflicts so that if an analyst explicitly overrides
    // create_new -> merge (e.g. typo fix), it updates the active stay in place rather than duplicating an open stay.
    let matchingStay: ExistingDetentionRef | null = null;
    if (
      !isConflict ||
      matchQuality === 'age_conflict' ||
      matchQuality === 'concurrent_custody_conflict' ||
      matchQuality === 'active_jacket_conflict'
    ) {
      if (incomingBookDate) {
        matchingStay = existingStays.find((s) => normalizeDateString(s.book_date_gcj) === incomingBookDate) || null;
      }
      if (!matchingStay) {
        const openStay = existingStays.find((s) => isStayOpen(s.departure_date)) || null;
        if (openStay && !isDepartedBeforeOpenStay(openStay.book_date_gcj, incomingDepartDate)) {
          matchingStay = openStay;
        }
      }
      if (!matchingStay) {
        const missingBookStay = existingStays.find((s) => !normalizeDateString(s.book_date_gcj)) || null;
        if (missingBookStay) {
          matchingStay = missingBookStay;
        }
      }
      if (!matchingStay && incomingDepartDate) {
        matchingStay = existingStays.find((s) => normalizeDateString(s.departure_date) === incomingDepartDate) || null;
      }
    }
    const newerOpenStay = !matchingStay
      ? existingStays.find((s) => isStayOpen(s.departure_date) && isDepartedBeforeOpenStay(s.book_date_gcj, incomingDepartDate)) || null
      : null;

    const existingCharges = matchingStay?.charges_summary
      ? matchingStay.charges_summary.split(' ;; ').map(c => c.trim()).filter(Boolean)
      : [];
    const existingCorr = correspondenceByDetainee.get(matchedDetainee.id) || null;
    const comparedStay = matchingStay || (existingStays[0] || null);

    // If an open stay already has an earlier book_date_gcj and incoming book_date_gcj is today's date
    // (e.g., from a CSV export where Excel's =TODAY() formula evaluated to today), preserve existing book_date_gcj
    // in diffing so current detainees don't generate noisy false diffs every day.
    const effectiveIncomingDetention = { ...detention };
    if (
      matchingStay &&
      isStayOpen(matchingStay.departure_date) &&
      matchingStay.book_date_gcj &&
      incomingBookDate === todayIso &&
      normalizeDateString(matchingStay.book_date_gcj) !== todayIso
    ) {
      effectiveIncomingDetention.book_date_gcj = matchingStay.book_date_gcj;
    }

    const diffs = computeFieldDiffs(
      matchedDetainee,
      comparedStay,
      existingCharges,
      existingCorr,
      detainee,
      effectiveIncomingDetention,
      charges,
      legal,
      habeas?.notes,
      correspondence
    );

    let matchType: MatchType;
    let severity: 'info' | 'warning' | 'danger';
    let reason: string;
    let suggestedAction: SuggestedAction;

    if (isConflict) {
      matchType = 'KEY_CONFLICT';
      severity = 'danger';
      if (matchQuality === 'active_jacket_conflict' && conflictReasonDetail) {
        const sameNameOnActiveJacket = areNamesCompatible(detainee.name, matchedDetainee.name);
        reason = `${conflictReasonDetail}. One active Jacket # cannot belong to two people in custody simultaneously — review before committing.`;
        suggestedAction = sameNameOnActiveJacket ? 'merge' : 'create_new';
      } else if ((matchQuality === 'age_conflict' || matchQuality === 'concurrent_custody_conflict') && conflictReasonDetail) {
        reason = `Full Name "${detainee.name || 'UNKNOWN'}" matches "${matchedDetainee.name}" in DB, but ${conflictReasonDetail}. Defaulting to Create Separate Person to avoid combining different detainees.`;
        suggestedAction = 'create_new';
      } else {
        reason = `ICE A# ${detainee.ice_case_number} matches "${matchedDetainee.name}" in DB, which conflicts with incoming Full Name "${detainee.name || 'UNKNOWN'}". Defaulting to Create Separate Person to avoid merging different people.`;
        suggestedAction = 'create_new';
      }
      conflictsCount++;
    } else if ((matchQuality === 'name_country' || matchQuality === 'name_only') && !reliableIce) {
      const hasChanges = diffs.some(d => d.status === 'added' || d.status === 'changed');
      if (matchingStay && !hasChanges) {
        matchType = 'EXACT_DUPLICATE';
        severity = 'info';
        reason = `Identical record already exists in database for ${matchedDetainee.name} (Booking Date: ${matchingStay.book_date_gcj || 'N/A'}). No new fields detected.`;
        suggestedAction = 'skip';
        exactDuplicatesCount++;
      } else {
        matchType = 'AMBIGUOUS_MATCH';
        severity = 'warning';
        const historicalNote = newerOpenStay
          ? ` Incoming record departed (${incomingDepartDate}) before the active stay's booking date (${newerOpenStay.book_date_gcj}), so merging will attach it as a separate historical stay without modifying the current custody stay.`
          : '';
        reason =
          (matchQuality === 'name_only'
            ? `Name (${matchedDetainee.name}) matches an existing detainee (country was blank or updated), without an ICE A# for deterministic verification.`
            : `Name (${matchedDetainee.name}) and Country (${detainee.country}) match an existing detainee, without an ICE A# for deterministic verification.`) +
          historicalNote;
        suggestedAction = 'merge';
        ambiguousCount++;
      }
    } else if (matchingStay) {
      // Matched existing stay (exact booking date, active/open in-custody stay, or backfilled stay)
      const hasChanges = diffs.some(d => d.status === 'added' || d.status === 'changed');
      if (!hasChanges) {
        matchType = 'EXACT_DUPLICATE';
        severity = 'info';
        reason = `Identical record already exists in database for ${matchedDetainee.name || 'UNKNOWN'} (ICE A#: ${matchedDetainee.ice_case_number || 'N/A'}, Booking Date: ${matchingStay.book_date_gcj || 'N/A'}). No new fields detected.`;
        suggestedAction = 'skip';
        exactDuplicatesCount++;
      } else {
        matchType = 'STAY_UPDATE';
        severity = 'warning';
        reason = isStayOpen(matchingStay.departure_date)
          ? `Detainee currently has an active in-custody stay (Booked: ${matchingStay.book_date_gcj || 'N/A'}). Incoming record updates this existing stay rather than creating a new stay.`
          : `Existing detention stay found for Booking Date ${matchingStay.book_date_gcj || 'N/A'}. Incoming record contains new or updated fields.`;
        suggestedAction = 'merge';
        stayUpdatesCount++;
      }
    } else if (existingStays.length === 0) {
      // Orphaned detainee profile with no recorded stays yet -> attach as initial stay (never call it a repeat)
      matchType = 'STAY_UPDATE';
      severity = 'warning';
      reason = `Detainee profile exists (${matchedDetainee.name}, ICE A#: ${matchedDetainee.ice_case_number || 'N/A'}) with no recorded detention stay yet. Incoming record will attach their initial stay.`;
      suggestedAction = 'merge';
      stayUpdatesCount++;
    } else {
      // Either all prior stays are departed and booking date is new, OR incoming is an older departed stay
      // predating the detainee's newer active custody stay -> attach as a separate stay
      matchType = 'REPEAT_BOOKING';
      severity = 'info';
      reason = newerOpenStay
        ? `Detainee profile exists (${matchedDetainee.name}, ICE A#: ${matchedDetainee.ice_case_number || 'N/A'}) with a newer active stay (Booked: ${newerOpenStay.book_date_gcj}), while incoming record departed earlier (${incomingDepartDate}). Adding as a separate historical stay without modifying the current custody stay.`
        : `Detainee profile exists (${matchedDetainee.name}, ICE A#: ${matchedDetainee.ice_case_number || 'N/A'}) with prior completed stay(s), and booking date (${incomingBookDate || 'Unknown'}) is new. Represents a repeat stay / recidivism.`;
      suggestedAction = 'merge';
      repeatBookingsCount++;
    }

    flaggedItems.push({
      id: `review_${index}`,
      rowIndex: index,
      matchType,
      severity,
      reason,
      suggestedAction,
      existingDetainee: matchedDetainee,
      existingDetention: comparedStay,
      matchedStayId: matchingStay ? matchingStay.id : null,
      existingCharges,
      existingCorrespondence: existingCorr,
      incomingDetainee: detainee,
      incomingDetention: detention,
      incomingCharges: charges,
      incomingLegal: legal,
      incomingHabeas: habeas,
      incomingCorrespondence: correspondence,
      rawJson,
      diffs
    });
  }

  return {
    summary: {
      totalRows: rawRows.length,
      cleanCount: cleanRows.length,
      flaggedCount: flaggedItems.length,
      exactDuplicatesCount,
      stayUpdatesCount,
      repeatBookingsCount,
      ambiguousCount,
      conflictsCount
    },
    cleanRows,
    flaggedItems
  };
}

// ---------------------------------------------------------------------------
// Manual Override Application & Normalization (for Curated Ingestion)
// ---------------------------------------------------------------------------

const ALLOWED_OVERRIDE_FIELDS = new Set<string>([
  'jacket_number',
  'name',
  'age',
  'race',
  'sex',
  'country',
  'ice_case_number',
  'book_date_gcj',
  'departure_date',
  'days_prior_facility',
  'cell',
  'came_from',
  'came_from_note',
  'sent_to',
  'exit_outcome',
  'sent_to_note',
  'delivering_agency',
  'charges',
  'judge_ordered',
  'decision_date',
  'habeas_notes',
  'penpal',
  'loc_note',
]);

function collectValidatedOverrides(decision: CuratedDecision): Record<string, string | null> {
  const merged: Record<string, string | null> = {};
  const sources = [decision.detaineeOverrides, decision.detentionOverrides, decision.fieldOverrides];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const [key, rawVal] of Object.entries(src)) {
      if (!ALLOWED_OVERRIDE_FIELDS.has(key)) continue;
      if (rawVal === null || rawVal === undefined) {
        merged[key] = null;
      } else {
        const trimmed = String(rawVal).trim();
        merged[key] = trimmed.length > 0 ? trimmed : null;
      }
    }
  }
  return merged;
}

function applyCuratedOverrides(
  base: NormalizedEntity,
  decision: CuratedDecision
): {
  normalized: NormalizedEntity;
  overriddenFields: Set<string>;
  diffs: Array<{ field: string; before: string | null; after: string | null }>;
} {
  const overrides = collectValidatedOverrides(decision);
  const overriddenFields = new Set<string>();
  const diffs: Array<{ field: string; before: string | null; after: string | null }> = [];

  const next: NormalizedEntity = {
    detainee: { ...base.detainee },
    detention: { ...base.detention },
    charges: [...base.charges],
    legal: { ...base.legal },
    habeas: { ...base.habeas },
    correspondence: { ...base.correspondence },
    rawJson: base.rawJson,
  };

  for (const [field, rawVal] of Object.entries(overrides)) {
    overriddenFields.add(field);
    let beforeVal: string | null = null;
    let afterVal: string | null = null;

    switch (field) {
      case 'jacket_number':
        beforeVal = next.detention.jacket_number ?? null;
        next.detention.jacket_number = rawVal ?? undefined;
        afterVal = next.detention.jacket_number ?? null;
        break;
      case 'name':
        beforeVal = next.detainee.name ?? null;
        next.detainee.name = rawVal ?? undefined;
        afterVal = next.detainee.name ?? null;
        break;
      case 'age':
        beforeVal = next.detainee.age ?? null;
        next.detainee.age = rawVal ?? undefined;
        afterVal = next.detainee.age ?? null;
        break;
      case 'race':
        beforeVal = next.detainee.race ?? null;
        next.detainee.race = rawVal ?? undefined;
        afterVal = next.detainee.race ?? null;
        break;
      case 'sex':
        beforeVal = next.detainee.sex ?? null;
        next.detainee.sex = rawVal ?? undefined;
        afterVal = next.detainee.sex ?? null;
        break;
      case 'country':
        beforeVal = next.detainee.country ?? null;
        next.detainee.country = rawVal ? (normalizeCountry(rawVal) ?? rawVal) : undefined;
        afterVal = next.detainee.country ?? null;
        break;
      case 'ice_case_number':
        beforeVal = next.detainee.ice_case_number ?? null;
        next.detainee.ice_case_number = rawVal ? (normalizeIceCaseNumber(rawVal) ?? rawVal) : undefined;
        afterVal = next.detainee.ice_case_number ?? null;
        break;
      case 'book_date_gcj':
        beforeVal = next.detention.book_date_gcj ?? null;
        next.detention.book_date_gcj = rawVal ? (normalizeDateString(rawVal) ?? rawVal) : undefined;
        afterVal = next.detention.book_date_gcj ?? null;
        break;
      case 'departure_date':
        beforeVal = next.detention.departure_date ?? null;
        next.detention.departure_date = rawVal ? (normalizeDateString(rawVal) ?? undefined) : undefined;
        afterVal = next.detention.departure_date ?? null;
        break;
      case 'days_prior_facility':
        beforeVal = next.detention.days_prior_facility != null ? String(next.detention.days_prior_facility) : null;
        next.detention.days_prior_facility = rawVal ?? undefined;
        afterVal = next.detention.days_prior_facility != null ? String(next.detention.days_prior_facility) : null;
        break;
      case 'cell':
        beforeVal = next.detention.cell ?? null;
        next.detention.cell = rawVal ?? undefined;
        afterVal = next.detention.cell ?? null;
        break;
      case 'came_from':
        beforeVal = next.detention.came_from ?? null;
        next.detention.came_from = rawVal ? (normalizeFacilityName(rawVal) ?? rawVal) : undefined;
        afterVal = next.detention.came_from ?? null;
        break;
      case 'came_from_note':
        beforeVal = next.detention.came_from_note ?? null;
        next.detention.came_from_note = rawVal ? (normalizeSentToNote(rawVal) ?? undefined) : undefined;
        afterVal = next.detention.came_from_note ?? null;
        break;
      case 'sent_to':
        beforeVal = next.detention.sent_to ?? null;
        next.detention.sent_to = rawVal ? (normalizeFacilityName(rawVal) ?? rawVal) : undefined;
        afterVal = next.detention.sent_to ?? null;
        break;
      case 'exit_outcome':
        beforeVal = next.detention.exit_outcome ?? null;
        next.detention.exit_outcome = rawVal ? (normalizeExitOutcome(rawVal) ?? undefined) : undefined;
        afterVal = next.detention.exit_outcome ?? null;
        break;
      case 'sent_to_note':
        beforeVal = next.detention.sent_to_note ?? null;
        next.detention.sent_to_note = rawVal ? (normalizeSentToNote(rawVal) ?? undefined) : undefined;
        afterVal = next.detention.sent_to_note ?? null;
        break;
      case 'delivering_agency':
        beforeVal = next.detention.delivering_agency ?? null;
        next.detention.delivering_agency = rawVal ? (normalizeAgencyName(rawVal) ?? rawVal) : undefined;
        afterVal = next.detention.delivering_agency ?? null;
        break;
      case 'charges':
        beforeVal = next.charges.length > 0 ? next.charges.join('; ') : null;
        next.charges = rawVal
          ? rawVal.split(/[;\n\r]+/).map((s) => s.trim()).filter(Boolean)
          : [];
        afterVal = next.charges.length > 0 ? next.charges.join('; ') : null;
        break;
      case 'judge_ordered':
        beforeVal = next.legal.judge_ordered ?? null;
        next.legal.judge_ordered = rawVal ? (normalizeJudgeOrdered(rawVal) ?? rawVal) : undefined;
        afterVal = next.legal.judge_ordered ?? null;
        break;
      case 'decision_date':
        beforeVal = next.legal.decision_date ?? null;
        next.legal.decision_date = rawVal ? (normalizeStrictDateString(rawVal) ?? undefined) : undefined;
        afterVal = next.legal.decision_date ?? null;
        break;
      case 'habeas_notes':
        beforeVal = next.habeas.notes ?? null;
        next.habeas.notes = rawVal ? (normalizeHabeasNotes(rawVal) ?? rawVal) : undefined;
        afterVal = next.habeas.notes ?? null;
        break;
      case 'penpal':
        beforeVal = next.correspondence.penpal ?? null;
        next.correspondence.penpal = rawVal ? (normalizePenpal(rawVal) ?? undefined) : undefined;
        next.correspondence.penpal_user_id = undefined;
        afterVal = next.correspondence.penpal ?? null;
        break;
      case 'loc_note':
        beforeVal = next.correspondence.loc_note ?? null;
        next.correspondence.loc_note = rawVal ? (normalizeLocNote(rawVal) ?? rawVal) : undefined;
        afterVal = next.correspondence.loc_note ?? null;
        break;
    }

    diffs.push({ field, before: beforeVal, after: afterVal });
  }

  return { normalized: next, overriddenFields, diffs };
}

// ---------------------------------------------------------------------------
// Curated Ingestion Commit Pipeline
// ---------------------------------------------------------------------------

export type ActivePenpalNameLookup = Map<string, { id: string; displayName: string } | 'AMBIGUOUS'>;

export function normalizePenpalLookupKey(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export async function buildActivePenpalNameLookup(db: D1Database): Promise<ActivePenpalNameLookup> {
  const lookup: ActivePenpalNameLookup = new Map();
  const { results } = await db
    .prepare(
      `SELECT id, name, email FROM user WHERE COALESCE(status, 'active') = 'active' AND role != 'viewer'`
    )
    .all<{ id: string; name: string | null; email: string }>();

  const registerKey = (key: string, entry: { id: string; displayName: string }) => {
    if (!key) return;
    const existing = lookup.get(key);
    if (!existing) {
      lookup.set(key, entry);
    } else if (existing !== 'AMBIGUOUS' && existing.id !== entry.id) {
      lookup.set(key, 'AMBIGUOUS');
    }
  };

  for (const u of results || []) {
    if (!u?.id) continue;
    const displayName = u.name && u.name.trim() ? u.name.trim() : u.email;
    const entry = { id: u.id, displayName };
    // Only auto-link by verified account email (never self-editable display name)
    // to prevent row-level access hijacking via profile rename before an import.
    registerKey(normalizePenpalLookupKey(u.email), entry);
  }

  return lookup;
}

export function matchActivePenpalByName(
  lookup: ActivePenpalNameLookup,
  rawName?: string | null
): { id: string; displayName: string } | null {
  const key = normalizePenpalLookupKey(rawName);
  if (!key) return null;
  const hit = lookup.get(key);
  if (!hit || hit === 'AMBIGUOUS') return null;
  return hit;
}

export async function resolveValidPenpalUsers(
  db: D1Database,
  rawIds: Array<string | null | undefined>
): Promise<Map<string, { id: string; displayName: string }>> {
  const uniqueIds = Array.from(
    new Set(
      rawIds
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean)
    )
  );
  const resolved = new Map<string, { id: string; displayName: string }>();
  if (uniqueIds.length === 0) return resolved;

  const CHUNK = 90;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const chunk = uniqueIds.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT id, name, email FROM user WHERE id IN (${placeholders}) AND COALESCE(status, 'active') = 'active' AND role != 'viewer'`
      )
      .bind(...chunk)
      .all<{ id: string; name: string | null; email: string }>();
    for (const u of results || []) {
      if (u && u.id) {
        const displayName = u.name && u.name.trim() ? u.name.trim() : u.email;
        resolved.set(u.id, { id: u.id, displayName });
      }
    }
  }

  for (const id of uniqueIds) {
    if (!resolved.has(id)) {
      throw new Error(
        `INVALID_PENPAL_USER_ERROR: Selected penpal account (${id}) was not found, is suspended, or is a read-only viewer account.`
      );
    }
  }

  return resolved;
}

export async function commitCuratedIngestion(
  db: D1Database,
  payload: IngestionCommitPayload
): Promise<IngestionCommitResult> {
  const { category, cleanRows, curatedDecisions } = payload;
  const statements: D1PreparedStatement[] = [];

  let insertedDetainees = 0;
  let updatedDetainees = 0;
  let insertedDetentions = 0;
  let updatedDetentions = 0;
  let skippedRows = 0;
  const appliedOverrides: ImportManualOverrideAudit[] = [];

  // 0a. Verify detention ownership for all merge decisions targeting a specific detention before any mutations
  const mergeDetentionChecks = curatedDecisions.filter(
    (d) => d.action === 'merge' && d.targetDetaineeId && d.targetDetentionId
  );
  if (mergeDetentionChecks.length > 0) {
    const uniqueDetentionIds = Array.from(
      new Set(mergeDetentionChecks.map((d) => String(d.targetDetentionId)))
    );
    const detentionOwnerMap = new Map<string, string>();
    const LOOKUP_CHUNK = 90;
    for (let i = 0; i < uniqueDetentionIds.length; i += LOOKUP_CHUNK) {
      const chunk = uniqueDetentionIds.slice(i, i + LOOKUP_CHUNK);
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await db
        .prepare(`SELECT id, detainee_id FROM detentions WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all<{ id: string; detainee_id: string }>();
      for (const row of results || []) {
        detentionOwnerMap.set(row.id, row.detainee_id);
      }
    }

    for (const d of mergeDetentionChecks) {
      const actualOwner = detentionOwnerMap.get(String(d.targetDetentionId));
      if (!actualOwner || actualOwner !== String(d.targetDetaineeId)) {
        throw new Error(
          `DETENTION_OWNERSHIP_ERROR: Detention ${d.targetDetentionId} does not belong to detainee ${d.targetDetaineeId}`
        );
      }
    }
  }

  // 0. Re-normalize client-supplied cleanRows & curatedDecisions server-side before resolving lookup FKs
  const facilityAliasMap = await loadFacilityAliasMap(db);
  const applyDestinationClassification = (
    entity: NormalizedEntity,
    overriddenFields?: Set<string>
  ) => {
    // Origin classification (respect explicit manual_entry or came_from override)
    if (category === 'manual_entry' || overriddenFields?.has('came_from')) {
      if (entity.detention.came_from) {
        const originHit = facilityAliasMap.get(normalizeFacilityAliasKey(entity.detention.came_from));
        if (originHit) entity.detention.came_from = originHit.name;
      }
      if (!overriddenFields?.has('came_from_note')) {
        entity.detention.came_from_note = normalizeSentToNote(entity.detention.came_from_note);
      }
    } else {
      const origin = classifyOriginText(
        entity.detention.came_from,
        facilityAliasMap,
        entity.detention.came_from_note
      );
      entity.detention.came_from = origin.came_from;
      if (!overriddenFields?.has('came_from_note')) {
        entity.detention.came_from_note = origin.came_from_note;
      }
    }

    // If analyst explicitly overrode sent_to, keep their facility name (still canonicalized via alias map if matched)
    if (category === 'manual_entry' || overriddenFields?.has('sent_to')) {
      if (entity.detention.sent_to) {
        const hit = facilityAliasMap.get(normalizeFacilityAliasKey(entity.detention.sent_to));
        if (hit) entity.detention.sent_to = hit.name;
        if (!overriddenFields?.has('exit_outcome') && !entity.detention.exit_outcome) {
          entity.detention.exit_outcome = 'Transferred';
        }
      }
      if (!overriddenFields?.has('exit_outcome')) {
        entity.detention.exit_outcome = normalizeExitOutcome(entity.detention.exit_outcome);
      }
      if (!overriddenFields?.has('sent_to_note')) {
        entity.detention.sent_to_note = normalizeSentToNote(entity.detention.sent_to_note);
      }
      return;
    }
    const dest = classifyDestinationText(
      entity.detention.sent_to,
      facilityAliasMap,
      entity.detention.exit_outcome,
      entity.detention.sent_to_note
    );
    if (!overriddenFields?.has('exit_outcome')) {
      entity.detention.exit_outcome = dest.exit_outcome;
    }
    entity.detention.sent_to = dest.sent_to;
    if (!overriddenFields?.has('sent_to_note')) {
      entity.detention.sent_to_note = dest.sent_to_note;
    }
  };

  const sanitizedCleanRows = cleanRows.map((item) => {
    if (typeof item.rawJson === 'string') {
      try {
        const parsed = JSON.parse(item.rawJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const norm = normalizeSpreadsheetRow(parsed);
          applyDestinationClassification(norm);
          return {
            rowIndex: item.rowIndex,
            normalized: norm,
            rawJson: item.rawJson
          };
        }
      } catch {
        // Fall through to field-level sanitization if rawJson is not valid JSON
      }
    }

    const norm = item.normalized || ({} as Partial<NormalizedEntity>);
    const dt = norm.detention || {};
    const lg = norm.legal || {};
    const safeRawJson = typeof item.rawJson === 'string' ? item.rawJson : JSON.stringify(norm);
    const built = {
      detainee: {
        ...(norm.detainee || {}),
        country: normalizeCountry(norm.detainee?.country),
        ice_case_number: normalizeIceCaseNumber(norm.detainee?.ice_case_number)
      },
      detention: {
        ...dt,
        book_date_gcj: normalizeDateString(dt.book_date_gcj) ?? undefined,
        departure_date: normalizeDateString(dt.departure_date) ?? undefined,
        came_from: normalizeFacilityName(dt.came_from),
        came_from_note: normalizeSentToNote(dt.came_from_note),
        sent_to: normalizeFacilityName(dt.sent_to),
        exit_outcome: normalizeExitOutcome(dt.exit_outcome),
        sent_to_note: normalizeSentToNote(dt.sent_to_note),
        delivering_agency: normalizeAgencyName(dt.delivering_agency)
      },
      charges: Array.isArray(norm.charges)
        ? norm.charges.map((c: any) => String(c).trim()).filter(Boolean)
        : [],
      legal: {
        judge_ordered: normalizeJudgeOrdered(lg.judge_ordered),
        decision_date: normalizeStrictDateString(lg.decision_date) ?? undefined
      },
      habeas: {
        notes: normalizeHabeasNotes(norm.habeas?.notes)
      },
      correspondence: {
        penpal: normalizePenpal(norm.correspondence?.penpal),
        loc_note: normalizeLocNote(norm.correspondence?.loc_note)
      },
      rawJson: safeRawJson
    } as NormalizedEntity;
    applyDestinationClassification(built);
    return {
      rowIndex: item.rowIndex,
      rawJson: safeRawJson,
      normalized: built
    };
  });

  const preparedDecisions: Array<{
    normalized: NormalizedEntity;
    overriddenFields: Set<string>;
    diffs: Array<{ field: string; before: string | null; after: string | null }>;
  } | null> = curatedDecisions.map((decision) => {
    if (decision.action === 'skip') return null;
    const baseNormalized = normalizeSpreadsheetRow(decision.incomingRow);
    const applied = applyCuratedOverrides(baseNormalized, decision);
    applyDestinationClassification(applied.normalized, applied.overriddenFields);
    return applied;
  });
  const normalizedDecisions: (NormalizedEntity | null)[] = preparedDecisions.map((p) => (p ? p.normalized : null));

  const facilityNames: (string | null | undefined)[] = [];
  const agencyNames: (string | null | undefined)[] = [];

  for (const item of sanitizedCleanRows) {
    const dt = item.normalized.detention;
    facilityNames.push(dt.came_from, dt.sent_to);
    agencyNames.push(dt.delivering_agency);
  }
  for (const norm of normalizedDecisions) {
    if (!norm) continue;
    facilityNames.push(norm.detention.came_from, norm.detention.sent_to);
    agencyNames.push(norm.detention.delivering_agency);
  }

  const [facilityMap, agencyMap] = await Promise.all([
    resolveLookupIds(db, 'facilities', facilityNames, facilityAliasMap),
    resolveLookupIds(db, 'agencies', agencyNames)
  ]);

  const cleanHabeasIds = await insertHabeasRecords(
    db,
    sanitizedCleanRows.map((item) => item.normalized.habeas?.notes)
  );
  const decisionHabeasIds = await insertHabeasRecords(
    db,
    normalizedDecisions.map((norm, idx) => {
      if (!norm) return null;
      const decision = curatedDecisions[idx];
      // Insert habeas notes for create_new, repeat-booking merge, AND existing-stay merge
      if (decision.action === 'create_new' || (decision.action === 'merge' && decision.targetDetaineeId)) {
        return norm.habeas?.notes;
      }
      return null;
    })
  );

  // Pre-fetch existing legal_proceedings (by targetDetentionId) and correspondence (by targetDetaineeId)
  // so existing-stay & repeat-booking merges coalesce-update in place instead of duplicating or dropping rows.
  const mergeTargetDetentionIds = Array.from(
    new Set(
      curatedDecisions
        .filter((d) => d.action === 'merge' && d.targetDetaineeId && d.targetDetentionId)
        .map((d) => String(d.targetDetentionId))
    )
  );
  const mergeTargetDetaineeIds = Array.from(
    new Set(
      curatedDecisions
        .filter((d) => d.action === 'merge' && d.targetDetaineeId)
        .map((d) => String(d.targetDetaineeId))
    )
  );

  const existingLegalByDetention = new Map<string, number>();
  for (let i = 0; i < mergeTargetDetentionIds.length; i += 90) {
    const chunk = mergeTargetDetentionIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT id, detention_id FROM legal_proceedings WHERE detention_id IN (${placeholders}) ORDER BY id DESC`)
      .bind(...chunk)
      .all<{ id: number; detention_id: string }>();
    for (const row of results || []) {
      if (row && !existingLegalByDetention.has(row.detention_id)) {
        existingLegalByDetention.set(row.detention_id, row.id);
      }
    }
  }

  // Validate any explicitly linked penpal_user_id accounts across clean rows & non-skipped decisions
  const requestedPenpalUserIds: string[] = [];
  for (const cr of cleanRows) {
    const uid = cr.normalized?.correspondence?.penpal_user_id;
    if (uid && uid.trim()) requestedPenpalUserIds.push(uid.trim());
  }
  for (let i = 0; i < curatedDecisions.length; i++) {
    if (curatedDecisions[i].action === 'skip') continue;
    const uid = preparedDecisions[i]?.normalized?.correspondence?.penpal_user_id;
    if (uid && uid.trim()) requestedPenpalUserIds.push(uid.trim());
  }
  const [validPenpalUsers, activePenpalNameLookup] = await Promise.all([
    resolveValidPenpalUsers(db, requestedPenpalUserIds),
    buildActivePenpalNameLookup(db),
  ]);

  let autoLinkedPenpalMatches = 0;

  const resolveCorrespondencePenpal = (corr?: { penpal?: string; penpal_user_id?: string }) => {
    const rawUid = corr?.penpal_user_id?.trim() || '';
    if (rawUid) {
      const valid = validPenpalUsers.get(rawUid)!;
      return { penpal: valid.displayName, penpalUserId: valid.id, autoLinked: false };
    }
    const plainName = corr?.penpal?.trim() || '';
    if (plainName) {
      const matched = matchActivePenpalByName(activePenpalNameLookup, plainName);
      if (matched) {
        return { penpal: matched.displayName, penpalUserId: matched.id, autoLinked: true };
      }
      return { penpal: plainName, penpalUserId: null, autoLinked: false };
    }
    return { penpal: null, penpalUserId: null, autoLinked: false };
  };

  const existingCorrByDetainee = new Map<
    string,
    { id: number; penpal: string | null; penpal_user_id: string | null; loc_note: string | null }
  >();
  for (let i = 0; i < mergeTargetDetaineeIds.length; i += 90) {
    const chunk = mergeTargetDetaineeIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`
        SELECT id, detainee_id, penpal, penpal_user_id, loc_note
        FROM correspondence
        WHERE detainee_id IN (${placeholders})
          AND COALESCE(is_active, 1) = 1
        ORDER BY id DESC
      `)
      .bind(...chunk)
      .all<{ id: number; detainee_id: string; penpal: string | null; penpal_user_id: string | null; loc_note: string | null }>();
    for (const row of results || []) {
      if (row && !existingCorrByDetainee.has(row.detainee_id)) {
        existingCorrByDetainee.set(row.detainee_id, {
          id: row.id,
          penpal: row.penpal ?? null,
          penpal_user_id: row.penpal_user_id ?? null,
          loc_note: row.loc_note ?? null
        });
      }
    }
  }

  // Pre-fetch authoritative before-snapshots for all curatedDecisions targets (merge, create_new, and skip)
  // so every per-row staging import report shows exact server-side existing values and before -> after diffs.
  const allReferencedDetaineeIds = Array.from(
    new Set(
      curatedDecisions
        .map((dec) => (dec.targetDetaineeId ? String(dec.targetDetaineeId).trim() : ''))
        .filter(Boolean)
    )
  );
  const allReferencedDetentionIds = Array.from(
    new Set(
      curatedDecisions
        .map((dec) => (dec.targetDetentionId ? String(dec.targetDetentionId).trim() : ''))
        .filter(Boolean)
    )
  );

  const existingDetaineeSnapshotMap = new Map<
    string,
    {
      name: string | null;
      age: string | null;
      country: string | null;
      sex: string | null;
      race: string | null;
      ice_case_number: string | null;
    }
  >();
  for (let i = 0; i < allReferencedDetaineeIds.length; i += 90) {
    const chunk = allReferencedDetaineeIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT id, name, age, country, sex, race, ice_case_number FROM detainees WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<any>();
    for (const r of results || []) {
      if (r?.id) {
        existingDetaineeSnapshotMap.set(r.id, {
          name: r.name ?? null,
          age: r.age ?? null,
          country: r.country ?? null,
          sex: r.sex ?? null,
          race: r.race ?? null,
          ice_case_number: r.ice_case_number ?? null,
        });
      }
    }
  }

  const existingDetentionSnapshotMap = new Map<
    string,
    { jacket_number: string | null; book_date_gcj: string | null; departure_date: string | null; cell: string | null }
  >();
  for (let i = 0; i < allReferencedDetentionIds.length; i += 90) {
    const chunk = allReferencedDetentionIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT id, jacket_number, book_date_gcj, departure_date, cell FROM detentions WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<any>();
    for (const r of results || []) {
      if (r?.id) {
        existingDetentionSnapshotMap.set(r.id, {
          jacket_number: r.jacket_number ?? null,
          book_date_gcj: r.book_date_gcj ?? null,
          departure_date: r.departure_date ?? null,
          cell: r.cell ?? null,
        });
      }
    }
  }

  // Pre-fetch all existing stays for referenced detainees so we have:
  //  1. Authoritative latest stay snapshot for per-row reports (even when targetDetentionId is omitted on REPEAT_BOOKING)
  //  2. Authoritative active/open stay map to enforce the hard domain invariant:
  //     one person can NEVER hold two concurrent open in-custody stays.
  const latestDetentionByDetainee = new Map<
    string,
    { id: string; jacket_number: string | null; book_date_gcj: string | null; departure_date: string | null; cell: string | null }
  >();
  const existingOpenStayByDetainee = new Map<
    string,
    { id: string; jacket_number: string | null; book_date_gcj: string | null; departure_date: string | null; cell: string | null }
  >();
  for (let i = 0; i < allReferencedDetaineeIds.length; i += 90) {
    const chunk = allReferencedDetaineeIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`
        SELECT id, detainee_id, jacket_number, book_date_gcj, departure_date, cell
        FROM detentions
        WHERE detainee_id IN (${placeholders})
        ORDER BY book_date_gcj DESC, created_at DESC
      `)
      .bind(...chunk)
      .all<{ id: string; detainee_id: string; jacket_number: string | null; book_date_gcj: string | null; departure_date: string | null; cell: string | null }>();
    for (const r of results || []) {
      if (!r?.detainee_id || !r.id) continue;
      const stayRef = {
        id: r.id,
        jacket_number: r.jacket_number ?? null,
        book_date_gcj: r.book_date_gcj ?? null,
        departure_date: r.departure_date ?? null,
        cell: r.cell ?? null,
      };
      if (!latestDetentionByDetainee.has(r.detainee_id)) {
        latestDetentionByDetainee.set(r.detainee_id, stayRef);
      }
      if (isStayOpen(r.departure_date) && !existingOpenStayByDetainee.has(r.detainee_id)) {
        existingOpenStayByDetainee.set(r.detainee_id, stayRef);
      }
      if (!existingDetentionSnapshotMap.has(r.id)) {
        existingDetentionSnapshotMap.set(r.id, {
          jacket_number: stayRef.jacket_number,
          book_date_gcj: stayRef.book_date_gcj,
          departure_date: stayRef.departure_date,
          cell: stayRef.cell,
        });
      }
    }
  }

  // Ensure legal_proceedings lookup also covers any open stays that could be coalesced into by the concurrent-custody guard
  const extraOpenStayIds = Array.from(existingOpenStayByDetainee.values())
    .map((s) => s.id)
    .filter((id) => !existingLegalByDetention.has(id));
  for (let i = 0; i < extraOpenStayIds.length; i += 90) {
    const chunk = extraOpenStayIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT id, detention_id FROM legal_proceedings WHERE detention_id IN (${placeholders}) ORDER BY id DESC`)
      .bind(...chunk)
      .all<{ id: number; detention_id: string }>();
    for (const row of results || []) {
      if (row && !existingLegalByDetention.has(row.detention_id)) {
        existingLegalByDetention.set(row.detention_id, row.id);
      }
    }
  }

  const importRunId = `run_${crypto.randomUUID()}`;

  const toSnapshot = (
    d: ExtractedDetainee,
    dt: ExtractedDetention,
    matchedBatchRowIndex?: number
  ): ImportRowReportSnapshot => ({
    name: d.name || null,
    age: d.age || null,
    country: d.country || null,
    sex: d.sex || null,
    race: d.race || null,
    ice_case_number: d.ice_case_number || null,
    jacket_number: dt.jacket_number || null,
    book_date_gcj: dt.book_date_gcj || null,
    departure_date: dt.departure_date || null,
    cell: dt.cell || null,
    ...(matchedBatchRowIndex !== undefined ? { matchedBatchRowIndex } : {}),
  });

  const computeEffectiveChanges = (
    before: ImportRowReportSnapshot | null | undefined,
    incoming: ImportRowReportSnapshot,
    overriddenFields?: Set<string>,
    includeStayFields: boolean = true,
    preserveCurrentAge: boolean = false
  ): Array<{ field: string; before: string | null; after: string | null }> => {
    if (!before) return [];
    const detaineeFields: Array<keyof ImportRowReportSnapshot> = [
      'name',
      'age',
      'country',
      'sex',
      'race',
      'ice_case_number',
    ];
    const stayFields: Array<keyof ImportRowReportSnapshot> = ['jacket_number', 'book_date_gcj', 'departure_date', 'cell'];
    const fields = includeStayFields ? [...detaineeFields, ...stayFields] : detaineeFields;
    const changes: Array<{ field: string; before: string | null; after: string | null }> = [];
    for (const field of fields) {
      const prevVal = (before[field] as string | null) ?? null;
      const inVal = (incoming[field] as string | null) ?? null;
      const isOverridden = Boolean(overriddenFields?.has(field));
      let nextVal: string | null;
      if (isOverridden) {
        nextVal = inVal;
      } else if (
        field === 'book_date_gcj' ||
        (preserveCurrentAge && field === 'age')
      ) {
        // Preserve existing value unless previously NULL (prevents rolling =TODAY() or older historical stays from overwriting)
        nextVal = prevVal ?? inVal;
      } else {
        nextVal = inVal ?? prevVal;
      }
      if ((prevVal || '').trim().toLowerCase() !== (nextVal || '').trim().toLowerCase()) {
        changes.push({ field, before: prevVal, after: nextVal });
      }
    }
    return changes;
  };

  const pushStagingRecord = (params: {
    dynamicId: string;
    rawJson: string;
    sourceRowIndex: number;
    outcome: ImportRowOutcome;
    matchType: string;
    matchReason: string;
    targetDetaineeId: string | null;
    targetDetentionId: string | null;
    report: ImportRowReportData;
  }) => {
    statements.push(
      db
        .prepare(
          `INSERT INTO dynamic_records (
            id, category, data_json, import_run_id, source_row_index,
            import_outcome, match_type, match_reason, target_detainee_id, target_detention_id, report_json,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
        )
        .bind(
          params.dynamicId,
          category,
          params.rawJson,
          importRunId,
          params.sourceRowIndex,
          params.outcome,
          params.matchType,
          params.matchReason.slice(0, 500),
          params.targetDetaineeId,
          params.targetDetentionId,
          JSON.stringify(params.report)
        )
    );
  };

  // 1. Process Clean Rows (intra-batch deduplication by ICE A#, Active-Custody Jacket #, and Full Name)
  const batchTodayIso = new Date().toISOString().split('T')[0];
  const batchByIce = new Map<string, Array<{ id: string; name: string | null }>>();
  const batchByActiveJacket = new Map<string, Array<{ id: string; name: string | null; ice: string | null }>>();
  const batchByCanonName = new Map<
    string,
    Array<{ id: string; country: string | null; ice: string | null; jacket: string | null; age: string | null }>
  >();
  const batchStaysByDetainee = new Map<
    string,
    Array<{ id: string; jacketNumber: string | null; bookDate: string | null; departureDate: string | null; cell: string | null; isOpen: boolean; firstRowIndex: number }>
  >();
  const batchDetaineeSnapshot = new Map<string, ImportRowReportSnapshot & { firstRowIndex: number }>();

  for (let i = 0; i < sanitizedCleanRows.length; i++) {
    const item = sanitizedCleanRows[i];
    const { normalized, rawJson, rowIndex } = item;
    const dynamicId = `rec_${crypto.randomUUID()}`;
    const d = normalized.detainee;
    const dt = normalized.detention;
    const incomingSnap = toSnapshot(d, dt);

    const bJacket = normalizeIdentifier(dt.jacket_number);
    const bIceRaw = normalizeIceKey(d.ice_case_number);
    const bIce = isReliableIceKey(bIceRaw) ? bIceRaw : null;
    const bCanonName = canonicalNameKey(d.name);
    const bCountry = normalizeName(d.country);
    const bookDateNorm = dt.book_date_gcj ? normalizeDateString(dt.book_date_gcj) : null;
    const departDateNorm = dt.departure_date ? normalizeDateString(dt.departure_date) : null;
    const stayIsOpen = isStayOpen(dt.departure_date);

    let existingBatchDetaineeId: string | undefined;
    let intraBatchMatchType: 'INTRA_BATCH_ICE' | 'INTRA_BATCH_ACTIVE_JACKET' | 'INTRA_BATCH_NAME' | null = null;
    let intraBatchMatchDetail = '';

    // 1. Match within batch by reliable ICE A# + compatible Full Name
    if (bIce) {
      const hit = (batchByIce.get(bIce) || []).find((entry) => areNamesCompatible(d.name, entry.name));
      if (hit) {
        existingBatchDetaineeId = hit.id;
        intraBatchMatchType = 'INTRA_BATCH_ICE';
        intraBatchMatchDetail = `reliable ICE A# (${d.ice_case_number}) + compatible Full Name`;
      }
    }
    // 1.5. Match within batch by Active-Custody Jacket # + compatible Full Name (both currently in custody)
    if (!existingBatchDetaineeId && bJacket && stayIsOpen) {
      const hit = (batchByActiveJacket.get(bJacket) || []).find((entry) => {
        if (bIce && entry.ice && bIce !== entry.ice) return false;
        const entryStays = batchStaysByDetainee.get(entry.id) || [];
        if (!entryStays.some((s) => s.isOpen)) return false;
        return areNamesCompatible(d.name, entry.name);
      });
      if (hit) {
        existingBatchDetaineeId = hit.id;
        intraBatchMatchType = 'INTRA_BATCH_ACTIVE_JACKET';
        intraBatchMatchDetail = `active-custody Jacket # (${dt.jacket_number}) + compatible Full Name`;
      }
    }
    // 2. Match within batch by Canonical Full Name + compatible Country, Concurrent-Custody & Age (provided ICE A#s don't conflict)
    if (!existingBatchDetaineeId && bCanonName) {
      const compatible = (batchByCanonName.get(bCanonName) || []).filter((entry) => {
        if (bIce && entry.ice && bIce !== entry.ice) return false;
        if (bCountry && entry.country && bCountry !== entry.country) return false;
        const entryStays = (batchStaysByDetainee.get(entry.id) || []).map((s) => ({
          jacket_number: s.jacketNumber,
          book_date_gcj: s.bookDate,
          departure_date: s.departureDate
        }));
        const custodyConflict = checkConcurrentCustodyConflict({
          existingJacket: entry.jacket,
          existingStays: entryStays,
          incomingJacket: dt.jacket_number,
          incomingBookDate: bookDateNorm,
          incomingDepartureDate: dt.departure_date,
          sameFile: true,
        });
        if (custodyConflict.conflict) return false;
        const ageCheck = checkAgeCompatibility(
          entry.age,
          batchTodayIso,
          entryStays,
          d.age,
          dt.book_date_gcj,
          dt.departure_date,
          batchTodayIso
        );
        if (!ageCheck.compatible) return false;
        return true;
      });
      if (compatible.length === 1) {
        existingBatchDetaineeId = compatible[0].id;
        intraBatchMatchType = 'INTRA_BATCH_NAME';
        intraBatchMatchDetail = `Canonical Full Name (${d.name || 'UNKNOWN'}) + compatible Country & Age`;
      } else if (compatible.length > 1 && bJacket) {
        const tieBreak = compatible.find((entry) => entry.jacket === bJacket);
        if (tieBreak) {
          existingBatchDetaineeId = tieBreak.id;
          intraBatchMatchType = 'INTRA_BATCH_NAME';
          intraBatchMatchDetail = `Canonical Full Name (${d.name || 'UNKNOWN'}) + Jacket # tie-breaker (${dt.jacket_number})`;
        }
      }
    }

    const habeusId = cleanHabeasIds[i];

    if (existingBatchDetaineeId) {
      const priorSnap = batchDetaineeSnapshot.get(existingBatchDetaineeId);
      const priorStays = batchStaysByDetainee.get(existingBatchDetaineeId) || [];
      let stayMatchReason = '';
      let matchedBatchStay = bookDateNorm ? priorStays.find((s) => s.bookDate === bookDateNorm) : undefined;
      let skippedNewerOpenBatchStay: { bookDate: string | null } | undefined;
      if (matchedBatchStay) {
        stayMatchReason = `matching booking date (${bookDateNorm})`;
      } else {
        const openBatchStay = priorStays.find((s) => s.isOpen);
        if (openBatchStay && !isDepartedBeforeOpenStay(openBatchStay.bookDate, departDateNorm)) {
          matchedBatchStay = openBatchStay;
          stayMatchReason = 'earlier row has an active (open) custody stay';
        } else {
          if (openBatchStay && isDepartedBeforeOpenStay(openBatchStay.bookDate, departDateNorm)) {
            skippedNewerOpenBatchStay = openBatchStay;
          }
          matchedBatchStay = priorStays.find((s) => !s.bookDate);
          if (matchedBatchStay) {
            stayMatchReason = 'earlier row had a blank booking date';
          } else if (departDateNorm) {
            matchedBatchStay = priorStays.find((s) => s.departureDate === departDateNorm);
            if (matchedBatchStay) {
              stayMatchReason = `matching departure date (${departDateNorm})`;
            }
          }
        }
      }

      const existingBeforeSnap: ImportRowReportSnapshot | null = priorSnap
        ? {
            name: priorSnap.name,
            age: priorSnap.age,
            country: priorSnap.country,
            sex: priorSnap.sex,
            race: priorSnap.race,
            ice_case_number: priorSnap.ice_case_number,
            jacket_number: matchedBatchStay ? matchedBatchStay.jacketNumber : priorSnap.jacket_number,
            book_date_gcj: matchedBatchStay ? matchedBatchStay.bookDate : priorSnap.book_date_gcj,
            departure_date: matchedBatchStay ? matchedBatchStay.departureDate : priorSnap.departure_date,
            cell: matchedBatchStay ? matchedBatchStay.cell : priorSnap.cell,
            matchedBatchRowIndex: matchedBatchStay ? matchedBatchStay.firstRowIndex : priorSnap.firstRowIndex,
          }
        : null;

      const matchedRowDisplay =
        existingBeforeSnap?.matchedBatchRowIndex !== undefined
          ? `#${existingBeforeSnap.matchedBatchRowIndex + 1}`
          : 'earlier row';

      // Same person appeared earlier in this same upload -> update detainee & attach or update stay without duplicating person.
      // If this row is an older departed stay predating an earlier open stay, preserve the current stay's age (fill-only).
      const preserveBatchCurrentProfile = Boolean(skippedNewerOpenBatchStay);
      statements.push(
        db.prepare(`
          UPDATE detainees SET
            name = COALESCE(?, name),
            age = ${preserveBatchCurrentProfile ? 'COALESCE(age, ?)' : 'COALESCE(?, age)'},
            race = COALESCE(?, race),
            sex = COALESCE(?, sex),
            country = COALESCE(?, country),
            ice_case_number = COALESCE(?, ice_case_number),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(
          d.name || null,
          d.age || null,
          d.race || null,
          d.sex || null,
          d.country || null,
          d.ice_case_number || null,
          existingBatchDetaineeId
        )
      );
      updatedDetainees++;

      if (priorSnap) {
        priorSnap.jacket_number = preserveBatchCurrentProfile
          ? (priorSnap.jacket_number || dt.jacket_number || null)
          : (dt.jacket_number || priorSnap.jacket_number);
        priorSnap.name = d.name || priorSnap.name;
        priorSnap.age = preserveBatchCurrentProfile
          ? (priorSnap.age || d.age || null)
          : (d.age || priorSnap.age);
        priorSnap.race = d.race || priorSnap.race;
        priorSnap.sex = d.sex || priorSnap.sex;
        priorSnap.country = d.country || priorSnap.country;
        priorSnap.ice_case_number = d.ice_case_number || priorSnap.ice_case_number;
      }

      if (bIce) {
        const list = batchByIce.get(bIce) || [];
        if (!list.some((e) => e.id === existingBatchDetaineeId)) {
          list.push({ id: existingBatchDetaineeId, name: d.name || null });
          batchByIce.set(bIce, list);
        }
      }
      if (bJacket && (stayIsOpen || priorStays.some((s) => s.isOpen))) {
        const list = batchByActiveJacket.get(bJacket) || [];
        const existingJacketEntry = list.find((e) => e.id === existingBatchDetaineeId);
        if (existingJacketEntry) {
          if (bIce && !existingJacketEntry.ice) existingJacketEntry.ice = bIce;
        } else {
          list.push({ id: existingBatchDetaineeId, name: d.name || null, ice: bIce });
          batchByActiveJacket.set(bJacket, list);
        }
      }
      if (bCanonName) {
        const list = batchByCanonName.get(bCanonName) || [];
        const existingEntry = list.find((e) => e.id === existingBatchDetaineeId);
        if (existingEntry) {
          if (bIce && !existingEntry.ice) existingEntry.ice = bIce;
          if (bCountry && !existingEntry.country) existingEntry.country = bCountry;
          if (bJacket && !existingEntry.jacket) existingEntry.jacket = bJacket;
          if (d.age && (!preserveBatchCurrentProfile || !existingEntry.age)) existingEntry.age = d.age;
        } else {
          list.push({ id: existingBatchDetaineeId, country: bCountry, ice: bIce, jacket: bJacket, age: d.age || null });
          batchByCanonName.set(bCanonName, list);
        }
      }

      if (matchedBatchStay) {
        const fieldChanges = computeEffectiveChanges(existingBeforeSnap, incomingSnap, undefined, true);
        pushStagingRecord({
          dynamicId,
          rawJson,
          sourceRowIndex: rowIndex,
          outcome: 'INTRA_BATCH_MERGED_STAY',
          matchType: intraBatchMatchType || 'INTRA_BATCH_NAME',
          matchReason: `Matched same-file row ${matchedRowDisplay} by ${intraBatchMatchDetail}; merged into existing stay (${stayMatchReason}).`,
          targetDetaineeId: existingBatchDetaineeId,
          targetDetentionId: matchedBatchStay.id,
          report: {
            incoming: incomingSnap,
            existing: existingBeforeSnap,
            fieldChanges,
          },
        });

        statements.push(
          db.prepare(`
            UPDATE detentions SET
              jacket_number = COALESCE(?, jacket_number),
              book_date_gcj = COALESCE(book_date_gcj, ?),
              departure_date = COALESCE(?, departure_date),
              cell = COALESCE(?, cell),
              days_prior_facility = COALESCE(?, days_prior_facility),
              came_from = COALESCE(?, came_from),
              came_from_note = COALESCE(?, came_from_note),
              sent_to = COALESCE(?, sent_to),
              exit_outcome = COALESCE(?, exit_outcome),
              sent_to_note = COALESCE(?, sent_to_note),
              delivering_agency = COALESCE(?, delivering_agency)
            WHERE id = ? AND detainee_id = ?
          `).bind(
            dt.jacket_number || null,
            dt.book_date_gcj || null,
            dt.departure_date || null,
            dt.cell || null,
            parseOptionalInt(dt.days_prior_facility),
            lookupId(facilityMap, dt.came_from),
            dt.came_from_note || null,
            lookupId(facilityMap, dt.sent_to),
            dt.exit_outcome || null,
            dt.sent_to_note || null,
            lookupId(agencyMap, dt.delivering_agency),
            matchedBatchStay.id,
            existingBatchDetaineeId
          )
        );
        if (!stayIsOpen) {
          matchedBatchStay.isOpen = false;
          if (departDateNorm) matchedBatchStay.departureDate = departDateNorm;
        }
        if (dt.jacket_number) matchedBatchStay.jacketNumber = dt.jacket_number;
        if (!matchedBatchStay.bookDate && bookDateNorm) matchedBatchStay.bookDate = bookDateNorm;
        if (dt.cell) matchedBatchStay.cell = dt.cell;
        updatedDetentions++;

        for (const ch of normalized.charges) {
          statements.push(
            db.prepare(`
              INSERT INTO charges (detention_id, charge_description)
              SELECT ?, ? WHERE NOT EXISTS (
                SELECT 1 FROM charges WHERE detention_id = ? AND charge_description = ?
              )
            `).bind(matchedBatchStay.id, ch, matchedBatchStay.id, ch)
          );
        }
      } else {
        // Genuine repeat stay within the same file for the same person
        const repeatDetentionId = `dtn_${crypto.randomUUID()}`;
        const fieldChanges = computeEffectiveChanges(existingBeforeSnap, incomingSnap, undefined, false, preserveBatchCurrentProfile);
        pushStagingRecord({
          dynamicId,
          rawJson,
          sourceRowIndex: rowIndex,
          outcome: 'INTRA_BATCH_REPEAT_STAY',
          matchType: intraBatchMatchType || 'INTRA_BATCH_NAME',
          matchReason: skippedNewerOpenBatchStay
            ? `Matched same-file row ${matchedRowDisplay} by ${intraBatchMatchDetail}; incoming record departed (${departDateNorm}) before the newer active stay's booking date (${skippedNewerOpenBatchStay.bookDate}), so attached as a separate historical stay without closing the active stay.`
            : `Matched same-file row ${matchedRowDisplay} by ${intraBatchMatchDetail}; prior stay was departed, so attached as a new repeat stay.`,
          targetDetaineeId: existingBatchDetaineeId,
          targetDetentionId: repeatDetentionId,
          report: {
            incoming: incomingSnap,
            existing: existingBeforeSnap,
            fieldChanges,
          },
        });

        statements.push(
          db.prepare(`
            INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, days_prior_facility, came_from, came_from_note, sent_to, exit_outcome, sent_to_note, delivering_agency, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          `).bind(
            repeatDetentionId,
            existingBatchDetaineeId,
            category,
            dt.jacket_number || null,
            dt.book_date_gcj || null,
            dt.departure_date || null,
            dt.cell || null,
            parseOptionalInt(dt.days_prior_facility),
            lookupId(facilityMap, dt.came_from),
            dt.came_from_note || null,
            lookupId(facilityMap, dt.sent_to),
            dt.exit_outcome || null,
            dt.sent_to_note || null,
            lookupId(agencyMap, dt.delivering_agency)
          )
        );
        priorStays.push({
          id: repeatDetentionId,
          jacketNumber: dt.jacket_number || null,
          bookDate: bookDateNorm,
          departureDate: departDateNorm,
          cell: dt.cell || null,
          isOpen: stayIsOpen,
          firstRowIndex: rowIndex
        });
        batchStaysByDetainee.set(existingBatchDetaineeId, priorStays);
        insertedDetentions++;

        for (const ch of normalized.charges) {
          statements.push(
            db.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(repeatDetentionId, ch)
          );
        }

        if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
          statements.push(
            db.prepare(
              'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
            ).bind(
              repeatDetentionId,
              habeusId,
              normalized.legal?.judge_ordered || null,
              normalized.legal?.decision_date || null
            )
          );
        }
      }

      const batchCorr = resolveCorrespondencePenpal(normalized.correspondence);
      if (batchCorr.autoLinked) autoLinkedPenpalMatches++;
      if (batchCorr.penpal || batchCorr.penpalUserId || normalized.correspondence?.loc_note) {
        statements.push(
          db.prepare(`
            INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at)
            SELECT ?, ?, ?, ?, 1, CURRENT_TIMESTAMP
            WHERE NOT EXISTS (
              SELECT 1 FROM correspondence WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1
            )
          `).bind(
            existingBatchDetaineeId,
            batchCorr.penpal,
            batchCorr.penpalUserId,
            normalized.correspondence?.loc_note || null,
            existingBatchDetaineeId
          )
        );
      }
      continue;
    }

    const detaineeId = `det_${crypto.randomUUID()}`;
    const detentionId = `dtn_${crypto.randomUUID()}`;

    pushStagingRecord({
      dynamicId,
      rawJson,
      sourceRowIndex: rowIndex,
      outcome: 'CLEAN_INSERTED',
      matchType: 'CLEAN',
      matchReason: 'No existing database or same-file match found; inserted as new detainee and detention stay.',
      targetDetaineeId: detaineeId,
      targetDetentionId: detentionId,
      report: {
        incoming: incomingSnap,
        existing: null,
        fieldChanges: [],
      },
    });

    if (bIce) {
      const list = batchByIce.get(bIce) || [];
      list.push({ id: detaineeId, name: d.name || null });
      batchByIce.set(bIce, list);
    }
    if (bJacket && stayIsOpen) {
      const list = batchByActiveJacket.get(bJacket) || [];
      list.push({ id: detaineeId, name: d.name || null, ice: bIce });
      batchByActiveJacket.set(bJacket, list);
    }
    if (bCanonName) {
      const list = batchByCanonName.get(bCanonName) || [];
      list.push({ id: detaineeId, country: bCountry, ice: bIce, jacket: bJacket, age: d.age || null });
      batchByCanonName.set(bCanonName, list);
    }
    batchStaysByDetainee.set(detaineeId, [
      { id: detentionId, jacketNumber: dt.jacket_number || null, bookDate: bookDateNorm, departureDate: departDateNorm, cell: dt.cell || null, isOpen: stayIsOpen, firstRowIndex: rowIndex }
    ]);
    batchDetaineeSnapshot.set(detaineeId, { ...incomingSnap, firstRowIndex: rowIndex });

    // Insert detainee
    statements.push(
      db.prepare(`
        INSERT INTO detainees (id, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `).bind(
        detaineeId,
        d.name || 'UNKNOWN',
        d.age || null,
        d.race || null,
        d.sex || null,
        d.country || null,
        d.ice_case_number || null,
        normalized.charges.length === 0 ? 1 : 0
      )
    );
    insertedDetainees++;

    // Insert detention stay
    statements.push(
      db.prepare(`
        INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, days_prior_facility, came_from, came_from_note, sent_to, exit_outcome, sent_to_note, delivering_agency, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).bind(
        detentionId,
        detaineeId,
        category,
        dt.jacket_number || null,
        dt.book_date_gcj || null,
        dt.departure_date || null,
        dt.cell || null,
        parseOptionalInt(dt.days_prior_facility),
        lookupId(facilityMap, dt.came_from),
        dt.came_from_note || null,
        lookupId(facilityMap, dt.sent_to),
        dt.exit_outcome || null,
        dt.sent_to_note || null,
        lookupId(agencyMap, dt.delivering_agency)
      )
    );
    insertedDetentions++;

    // Insert charges
    for (const ch of normalized.charges) {
      statements.push(
        db.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(detentionId, ch)
      );
    }

    // Insert legal proceedings (linking habeas record if present)
    if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
      statements.push(
        db.prepare(
          'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
        ).bind(
          detentionId,
          habeusId,
          normalized.legal?.judge_ordered || null,
          normalized.legal?.decision_date || null
        )
      );
    }

    // Insert correspondence
    const cleanCorr = resolveCorrespondencePenpal(normalized.correspondence);
    if (cleanCorr.autoLinked) autoLinkedPenpalMatches++;
    if (cleanCorr.penpal || cleanCorr.penpalUserId || normalized.correspondence?.loc_note) {
      statements.push(
        db.prepare('INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)').bind(
          detaineeId,
          cleanCorr.penpal,
          cleanCorr.penpalUserId,
          normalized.correspondence?.loc_note || null
        )
      );
    }
  }

  // 2. Process Curated Decisions (every row, including skipped, is recorded in dynamic_records with full report metadata)
  for (let idx = 0; idx < curatedDecisions.length; idx++) {
    const decision = curatedDecisions[idx];
    const { action, targetDetaineeId, targetDetentionId, incomingRow, rowIndex, chosenSource } = decision;
    const rawJson = JSON.stringify(incomingRow);
    const dynamicId = `rec_${crypto.randomUUID()}`;

    const refDetainee = targetDetaineeId ? existingDetaineeSnapshotMap.get(targetDetaineeId) : undefined;
    const refDetention =
      (targetDetentionId ? existingDetentionSnapshotMap.get(targetDetentionId) : undefined) ||
      (targetDetaineeId ? latestDetentionByDetainee.get(targetDetaineeId) : undefined);
    const existingDbSnap: ImportRowReportSnapshot | null = refDetainee
      ? {
          name: refDetainee.name,
          age: refDetainee.age,
          country: refDetainee.country,
          sex: refDetainee.sex,
          race: refDetainee.race,
          ice_case_number: refDetainee.ice_case_number,
          jacket_number: refDetention?.jacket_number ?? null,
          book_date_gcj: refDetention?.book_date_gcj ?? null,
          departure_date: refDetention?.departure_date ?? null,
          cell: refDetention?.cell ?? null,
          hasStay: Boolean(refDetention),
        }
      : null;

    if (action === 'skip') {
      const skipNorm = normalizeSpreadsheetRow(incomingRow);
      if (skipNorm.detention.book_date_gcj) {
        skipNorm.detention.book_date_gcj =
          normalizeDateString(skipNorm.detention.book_date_gcj) || skipNorm.detention.book_date_gcj;
      }
      if (skipNorm.detention.departure_date) {
        skipNorm.detention.departure_date =
          normalizeDateString(skipNorm.detention.departure_date) || skipNorm.detention.departure_date;
      }
      const skipIncomingSnap = toSnapshot(skipNorm.detainee, skipNorm.detention);
      pushStagingRecord({
        dynamicId,
        rawJson,
        sourceRowIndex: rowIndex,
        outcome: 'SKIPPED',
        matchType: sanitizeMatchType(decision.matchType, 'EXACT_DUPLICATE'),
        matchReason:
          decision.matchReason ||
          'Row matched an existing database record and was skipped during curation.',
        targetDetaineeId: targetDetaineeId || null,
        targetDetentionId: targetDetentionId || null,
        report: {
          incoming: skipIncomingSnap,
          existing: existingDbSnap,
          decision: {
            action: 'skip',
            chosenSource: chosenSource || 'existing',
            hadManualOverrides: false,
          },
          fieldChanges: [],
        },
      });
      skippedRows++;
      continue;
    }

    const prepared = preparedDecisions[idx]!;
    const normalized = prepared.normalized;
    const overriddenFields = prepared.overriddenFields;
    const overrideDiffs = prepared.diffs;
    const d = normalized.detainee;
    const dt = normalized.detention;
    const curatedIncomingSnap = toSnapshot(d, dt);

    if (action === 'create_new') {
      // Split / Create as completely new person
      const newDetaineeId = `det_${crypto.randomUUID()}`;
      const newDetentionId = `dtn_${crypto.randomUUID()}`;

      pushStagingRecord({
        dynamicId,
        rawJson,
        sourceRowIndex: rowIndex,
        outcome: 'CURATED_CREATED_NEW',
        matchType: sanitizeMatchType(decision.matchType, 'KEY_CONFLICT'),
        matchReason:
          decision.matchReason ||
          'Flagged match was split into a separate new detainee record.',
        targetDetaineeId: newDetaineeId,
        targetDetentionId: newDetentionId,
        report: {
          incoming: curatedIncomingSnap,
          existing: existingDbSnap,
          decision: {
            action: 'create_new',
            chosenSource: chosenSource || 'incoming',
            hadManualOverrides: overrideDiffs.length > 0,
          },
          fieldChanges: overrideDiffs,
        },
      });

      if (overrideDiffs.length > 0) {
        appliedOverrides.push({
          rowIndex,
          action: 'create_new',
          detaineeId: newDetaineeId,
          detentionId: newDetentionId,
          diffs: overrideDiffs,
        });
      }

      statements.push(
        db.prepare(`
          INSERT INTO detainees (id, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).bind(
          newDetaineeId,
          d.name || 'UNKNOWN',
          d.age || null,
          d.race || null,
          d.sex || null,
          d.country || null,
          d.ice_case_number || null,
          normalized.charges.length === 0 ? 1 : 0
        )
      );
      insertedDetainees++;

      statements.push(
        db.prepare(`
          INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, days_prior_facility, came_from, came_from_note, sent_to, exit_outcome, sent_to_note, delivering_agency, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).bind(
          newDetentionId,
          newDetaineeId,
          category,
          dt.jacket_number || null,
          dt.book_date_gcj || null,
          dt.departure_date || null,
          dt.cell || null,
          parseOptionalInt(dt.days_prior_facility),
          lookupId(facilityMap, dt.came_from),
          dt.came_from_note || null,
          lookupId(facilityMap, dt.sent_to),
          dt.exit_outcome || null,
          dt.sent_to_note || null,
          lookupId(agencyMap, dt.delivering_agency)
        )
      );
      insertedDetentions++;

      for (const ch of normalized.charges) {
        statements.push(
          db.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(newDetentionId, ch)
        );
      }

      const habeusId = decisionHabeasIds[idx];
      if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
        statements.push(
          db.prepare(
            'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
          ).bind(
            newDetentionId,
            habeusId,
            normalized.legal?.judge_ordered || null,
            normalized.legal?.decision_date || null
          )
        );
      }

      const createCorr = resolveCorrespondencePenpal(normalized.correspondence);
      if (createCorr.autoLinked) autoLinkedPenpalMatches++;
      if (createCorr.penpal || createCorr.penpalUserId || normalized.correspondence?.loc_note) {
        statements.push(
          db.prepare('INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)').bind(
            newDetaineeId,
            createCorr.penpal,
            createCorr.penpalUserId,
            normalized.correspondence?.loc_note || null
          )
        );
      }
    } else if (action === 'merge' && targetDetaineeId) {
      // Hard domain invariant: one person can NEVER hold two concurrent open in-custody stays.
      // If a merge arrives without targetDetentionId (e.g., REPEAT_BOOKING or overridden conflict) while the
      // incoming stay is open AND this detainee already has an open stay in D1 (or opened earlier in this commit),
      // coalesce into the existing open stay instead of inserting a duplicate in-custody stay.
      const existingOpenStay = existingOpenStayByDetainee.get(targetDetaineeId);
      const incomingStayIsOpen = isStayOpen(dt.departure_date);
      let effectiveTargetDetentionId: string | undefined = targetDetentionId || undefined;
      let coercedIntoOpenStay = false;
      if (!effectiveTargetDetentionId && incomingStayIsOpen && existingOpenStay) {
        effectiveTargetDetentionId = existingOpenStay.id;
        coercedIntoOpenStay = true;
        if (existingDbSnap) {
          existingDbSnap.jacket_number = existingOpenStay.jacket_number;
          existingDbSnap.book_date_gcj = existingOpenStay.book_date_gcj;
          existingDbSnap.departure_date = existingOpenStay.departure_date;
          existingDbSnap.cell = existingOpenStay.cell;
          existingDbSnap.hasStay = true;
        }
      }

      // Merge with existing detainee (explicit overrides overwrite directly even if null; non-overridden fields COALESCE).
      // If attaching an older departed stay predating the detainee's newer active stay, preserve existing age (fill-only).
      const existingOpenBook = !effectiveTargetDetentionId
        ? existingOpenStay?.book_date_gcj ?? undefined
        : undefined;
      const preserveCurrentProfile = Boolean(
        existingOpenBook && isDepartedBeforeOpenStay(existingOpenBook, dt.departure_date)
      );

      const detaineeCols: Array<[string, string | null]> = [
        ['name', d.name || null],
        ['age', d.age || null],
        ['race', d.race || null],
        ['sex', d.sex || null],
        ['country', d.country || null],
        ['ice_case_number', d.ice_case_number || null],
      ];
      const detaineeSetClauses = detaineeCols.map(([col]) => {
        if (overriddenFields.has(col)) return `${col} = ?`;
        if (preserveCurrentProfile && col === 'age') {
          return `${col} = COALESCE(${col}, ?)`;
        }
        return `${col} = COALESCE(?, ${col})`;
      });
      const detaineeBindings: any[] = detaineeCols.map(([, val]) => val);
      if (overriddenFields.has('charges')) {
        detaineeSetClauses.push('is_uncharged = ?');
        detaineeBindings.push(normalized.charges.length === 0 ? 1 : 0);
      }
      detaineeSetClauses.push('updated_at = CURRENT_TIMESTAMP');
      detaineeBindings.push(targetDetaineeId);

      statements.push(
        db.prepare(`UPDATE detainees SET ${detaineeSetClauses.join(', ')} WHERE id = ?`).bind(...detaineeBindings)
      );
      updatedDetainees++;

      const habeusId = decisionHabeasIds[idx];
      let finalDetentionId: string | null = effectiveTargetDetentionId || null;

      if (effectiveTargetDetentionId) {
        // Update existing detention stay (ownership already verified above; AND detainee_id = ? enforced as defense-in-depth)
        const detentionCols: Array<[string, any]> = [
          ['jacket_number', dt.jacket_number || null],
          ['book_date_gcj', dt.book_date_gcj || null],
          ['departure_date', dt.departure_date || null],
          ['cell', dt.cell || null],
          ['days_prior_facility', parseOptionalInt(dt.days_prior_facility)],
          ['came_from', lookupId(facilityMap, dt.came_from)],
          ['came_from_note', dt.came_from_note || null],
          ['sent_to', lookupId(facilityMap, dt.sent_to)],
          ['exit_outcome', dt.exit_outcome || null],
          ['sent_to_note', dt.sent_to_note || null],
          ['delivering_agency', lookupId(agencyMap, dt.delivering_agency)],
        ];
        const detentionSetClauses = detentionCols.map(([col]) => {
          if (overriddenFields.has(col)) return `${col} = ?`;
          // Never overwrite an existing book_date_gcj on a merge (prevents rolling =TODAY() arrival dates from clobbering original intake dates),
          // while still backfilling if book_date_gcj was previously NULL.
          if (col === 'book_date_gcj') return `book_date_gcj = COALESCE(book_date_gcj, ?)`;
          return `${col} = COALESCE(?, ${col})`;
        });
        const detentionBindings: any[] = detentionCols.map(([, val]) => val);
        detentionBindings.push(effectiveTargetDetentionId, targetDetaineeId);

        statements.push(
          db.prepare(
            `UPDATE detentions SET ${detentionSetClauses.join(', ')} WHERE id = ? AND detainee_id = ?`
          ).bind(...detentionBindings)
        );
        updatedDetentions++;

        if (overriddenFields.has('charges')) {
          // Explicit charges override replaces stay charges verbatim
          statements.push(db.prepare('DELETE FROM charges WHERE detention_id = ?').bind(effectiveTargetDetentionId));
          for (const ch of normalized.charges) {
            statements.push(
              db.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(effectiveTargetDetentionId, ch)
            );
          }
        } else {
          // Add charges that don't already exist
          for (const ch of normalized.charges) {
            statements.push(
              db.prepare(`
                INSERT INTO charges (detention_id, charge_description)
                SELECT ?, ? WHERE NOT EXISTS (
                  SELECT 1 FROM charges WHERE detention_id = ? AND charge_description = ?
                )
              `).bind(effectiveTargetDetentionId, ch, effectiveTargetDetentionId, ch)
            );
          }
        }

        // Update or insert legal_proceedings + habeas for this stay
        const legalOverridden =
          overriddenFields.has('judge_ordered') ||
          overriddenFields.has('decision_date') ||
          overriddenFields.has('habeas_notes');
        if (legalOverridden || normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
          const existingLegalId = existingLegalByDetention.get(effectiveTargetDetentionId);
          if (existingLegalId !== undefined) {
            const legalSet: string[] = [
              overriddenFields.has('habeas_notes') ? 'habeus_id = ?' : 'habeus_id = COALESCE(?, habeus_id)',
              overriddenFields.has('judge_ordered') ? 'judge_ordered = ?' : 'judge_ordered = COALESCE(?, judge_ordered)',
              overriddenFields.has('decision_date') ? 'decision_date = ?' : 'decision_date = COALESCE(?, decision_date)',
            ];
            statements.push(
              db.prepare(`UPDATE legal_proceedings SET ${legalSet.join(', ')} WHERE id = ?`).bind(
                habeusId,
                normalized.legal?.judge_ordered || null,
                normalized.legal?.decision_date || null,
                existingLegalId
              )
            );
          } else if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
            statements.push(
              db.prepare(
                'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
              ).bind(
                effectiveTargetDetentionId,
                habeusId,
                normalized.legal?.judge_ordered || null,
                normalized.legal?.decision_date || null
              )
            );
          }
        }

        // Keep open-stay tracking synchronized if this merge closed or updated the active stay
        if (existingOpenStay && existingOpenStay.id === effectiveTargetDetentionId) {
          if (!incomingStayIsOpen) {
            existingOpenStayByDetainee.delete(targetDetaineeId);
          } else {
            existingOpenStay.jacket_number = overriddenFields.has('jacket_number')
              ? (dt.jacket_number || null)
              : (dt.jacket_number || existingOpenStay.jacket_number);
            existingOpenStay.book_date_gcj = overriddenFields.has('book_date_gcj')
              ? (dt.book_date_gcj || null)
              : (existingOpenStay.book_date_gcj || dt.book_date_gcj || null);
            existingOpenStay.cell = overriddenFields.has('cell')
              ? (dt.cell || null)
              : (dt.cell || existingOpenStay.cell);
          }
        }
      } else {
        // Repeat booking stay for existing detainee
        const newDetentionId = `dtn_${crypto.randomUUID()}`;
        finalDetentionId = newDetentionId;
        statements.push(
          db.prepare(`
            INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, days_prior_facility, came_from, came_from_note, sent_to, exit_outcome, sent_to_note, delivering_agency, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          `).bind(
            newDetentionId,
            targetDetaineeId,
            category,
            dt.jacket_number || null,
            dt.book_date_gcj || null,
            dt.departure_date || null,
            dt.cell || null,
            parseOptionalInt(dt.days_prior_facility),
            lookupId(facilityMap, dt.came_from),
            dt.came_from_note || null,
            lookupId(facilityMap, dt.sent_to),
            dt.exit_outcome || null,
            dt.sent_to_note || null,
            lookupId(agencyMap, dt.delivering_agency)
          )
        );
        insertedDetentions++;

        if (incomingStayIsOpen) {
          existingOpenStayByDetainee.set(targetDetaineeId, {
            id: newDetentionId,
            jacket_number: dt.jacket_number || null,
            book_date_gcj: dt.book_date_gcj || null,
            departure_date: dt.departure_date || null,
            cell: dt.cell || null,
          });
        }

        for (const ch of normalized.charges) {
          statements.push(
            db.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(newDetentionId, ch)
          );
        }

        if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
          statements.push(
            db.prepare(
              'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
            ).bind(
              newDetentionId,
              habeusId,
              normalized.legal?.judge_ordered || null,
              normalized.legal?.decision_date || null
            )
          );
        }
      }

      if (overrideDiffs.length > 0) {
        appliedOverrides.push({
          rowIndex,
          action: 'merge',
          detaineeId: targetDetaineeId,
          detentionId: finalDetentionId,
          diffs: overrideDiffs,
        });
      }

      const mergeFieldChanges = computeEffectiveChanges(
        existingDbSnap,
        curatedIncomingSnap,
        overriddenFields,
        Boolean(effectiveTargetDetentionId),
        preserveCurrentProfile
      );
      pushStagingRecord({
        dynamicId,
        rawJson,
        sourceRowIndex: rowIndex,
        outcome: effectiveTargetDetentionId ? 'CURATED_MERGED_STAY' : 'CURATED_REPEAT_STAY',
        matchType: coercedIntoOpenStay
          ? 'STAY_UPDATE'
          : sanitizeMatchType(decision.matchType, effectiveTargetDetentionId ? 'STAY_UPDATE' : 'REPEAT_BOOKING'),
        matchReason: coercedIntoOpenStay
          ? `Merged into existing active in-custody stay (${effectiveTargetDetentionId}) to enforce single concurrent custody invariant.`
          : decision.matchReason ||
            (effectiveTargetDetentionId
              ? 'Merged into existing database detainee and detention stay.'
              : 'Merged into existing database detainee as a new repeat stay.'),
        targetDetaineeId,
        targetDetentionId: finalDetentionId,
        report: {
          incoming: curatedIncomingSnap,
          existing: existingDbSnap,
          decision: {
            action: 'merge',
            chosenSource: chosenSource || 'incoming',
            hadManualOverrides: overrideDiffs.length > 0,
          },
          fieldChanges: mergeFieldChanges,
        },
      });

      // Keep in-memory DB snapshot fresh in case multiple curated rows in the same file target the same detainee
      if (refDetainee) {
        refDetainee.name = overriddenFields.has('name') ? (d.name || null) : (d.name || refDetainee.name);
        refDetainee.age = overriddenFields.has('age')
          ? (d.age || null)
          : preserveCurrentProfile
            ? (refDetainee.age || d.age || null)
            : (d.age || refDetainee.age);
        refDetainee.country = overriddenFields.has('country') ? (d.country || null) : (d.country || refDetainee.country);
        refDetainee.sex = overriddenFields.has('sex') ? (d.sex || null) : (d.sex || refDetainee.sex);
        refDetainee.race = overriddenFields.has('race') ? (d.race || null) : (d.race || refDetainee.race);
        refDetainee.ice_case_number = overriddenFields.has('ice_case_number')
          ? (d.ice_case_number || null)
          : (d.ice_case_number || refDetainee.ice_case_number);
      }
      if (effectiveTargetDetentionId && refDetention) {
        refDetention.jacket_number = overriddenFields.has('jacket_number')
          ? (dt.jacket_number || null)
          : (dt.jacket_number || refDetention.jacket_number);
        refDetention.book_date_gcj = overriddenFields.has('book_date_gcj')
          ? (dt.book_date_gcj || null)
          : (refDetention.book_date_gcj || dt.book_date_gcj || null);
        refDetention.departure_date = overriddenFields.has('departure_date')
          ? (dt.departure_date || null)
          : (dt.departure_date || refDetention.departure_date);
        refDetention.cell = overriddenFields.has('cell') ? (dt.cell || null) : (dt.cell || refDetention.cell);
      }

      // Update or rotate correspondence (preserve old penpal as disabled history when changed or explicitly cleared)
      const penpalOverridden = overriddenFields.has('penpal');
      const locNoteOverridden = overriddenFields.has('loc_note');
      const mergeCorr = resolveCorrespondencePenpal(normalized.correspondence);
      const existingCorr = existingCorrByDetainee.get(targetDetaineeId);
      // On merge, if existing active correspondence is an unlinked plain-text penpal and no new penpal/clear override was supplied,
      // also auto-link it if an unambiguous active penpal account matches its display name.
      let upgradedExistingMatch: { id: string; displayName: string } | null = null;
      if (
        !penpalOverridden &&
        !mergeCorr.penpal &&
        !mergeCorr.penpalUserId &&
        existingCorr &&
        !existingCorr.penpal_user_id &&
        existingCorr.penpal
      ) {
        upgradedExistingMatch = matchActivePenpalByName(activePenpalNameLookup, existingCorr.penpal);
      }

      if (
        penpalOverridden ||
        locNoteOverridden ||
        mergeCorr.penpal ||
        mergeCorr.penpalUserId ||
        upgradedExistingMatch ||
        normalized.correspondence?.loc_note
      ) {
        if (mergeCorr.autoLinked || upgradedExistingMatch) {
          autoLinkedPenpalMatches++;
        }
        const incomingPenpal = mergeCorr.penpal ?? upgradedExistingMatch?.displayName ?? null;
        const incomingPenpalUserId = mergeCorr.penpalUserId ?? upgradedExistingMatch?.id ?? null;
        const incomingLocNote = normalized.correspondence?.loc_note || null;
        const oldPenpal = existingCorr?.penpal?.trim() ? existingCorr.penpal.trim() : null;
        const oldPenpalUserId = existingCorr?.penpal_user_id?.trim() ? existingCorr.penpal_user_id.trim() : null;
        const resolvedLocNote = locNoteOverridden ? incomingLocNote : (incomingLocNote || existingCorr?.loc_note || null);

        const penpalNameChanged =
          oldPenpal !== null &&
          ((incomingPenpal !== null && oldPenpal.toLowerCase() !== incomingPenpal.toLowerCase()) ||
            (penpalOverridden && incomingPenpal === null));
        const penpalUserRotated =
          oldPenpalUserId !== null &&
          ((incomingPenpalUserId !== null && oldPenpalUserId !== incomingPenpalUserId) ||
            (penpalOverridden && incomingPenpal === null));

        const shouldDeactivatePrevious = Boolean(existingCorr && (penpalNameChanged || penpalUserRotated));

        if (shouldDeactivatePrevious && existingCorr) {
          statements.push(
            db.prepare(
              'UPDATE correspondence SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1'
            ).bind(targetDetaineeId)
          );
          if (incomingPenpal !== null || incomingPenpalUserId !== null || resolvedLocNote !== null) {
            statements.push(
              db.prepare(
                'INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
              ).bind(targetDetaineeId, incomingPenpal, incomingPenpalUserId, resolvedLocNote)
            );
          }
          existingCorrByDetainee.set(targetDetaineeId, {
            id: existingCorr.id,
            penpal: incomingPenpal,
            penpal_user_id: incomingPenpalUserId,
            loc_note: resolvedLocNote
          });
        } else if (existingCorr) {
          const corrSet = [
            penpalOverridden ? 'penpal = ?' : 'penpal = COALESCE(?, penpal)',
            penpalOverridden ? 'penpal_user_id = ?' : 'penpal_user_id = COALESCE(?, penpal_user_id)',
            locNoteOverridden ? 'loc_note = ?' : 'loc_note = COALESCE(?, loc_note)',
          ];
          statements.push(
            db.prepare(`UPDATE correspondence SET ${corrSet.join(', ')} WHERE id = ?`).bind(
              incomingPenpal,
              incomingPenpalUserId,
              incomingLocNote,
              existingCorr.id
            )
          );
          if (incomingPenpalUserId && !existingCorr.penpal_user_id) {
            existingCorrByDetainee.set(targetDetaineeId, {
              ...existingCorr,
              penpal: incomingPenpal ?? existingCorr.penpal,
              penpal_user_id: incomingPenpalUserId,
              loc_note: resolvedLocNote
            });
          }
        } else if (incomingPenpal !== null || incomingPenpalUserId !== null || incomingLocNote !== null) {
          statements.push(
            db.prepare(
              'INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
            ).bind(
              targetDetaineeId,
              incomingPenpal,
              incomingPenpalUserId,
              incomingLocNote
            )
          );
        }
      }
    }
  }

  // 3. Execute in atomic chunks of 80 statements
  const CHUNK_SIZE = 80;
  for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
    const chunk = statements.slice(i, i + CHUNK_SIZE);
    await db.batch(chunk);
  }

  const manualOverrideFieldsCount = appliedOverrides.reduce((acc, o) => acc + o.diffs.length, 0);

  return {
    success: true,
    importRunId,
    insertedDetainees,
    updatedDetainees,
    insertedDetentions,
    updatedDetentions,
    skippedRows,
    totalProcessed: cleanRows.length + curatedDecisions.length,
    manualOverrideRecordsCount: appliedOverrides.length,
    manualOverrideFieldsCount,
    appliedOverrides,
    autoLinkedPenpalMatches,
  };
}
