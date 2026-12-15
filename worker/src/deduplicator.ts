import { normalizeSpreadsheetRow, normalizeDateString, normalizeStrictDateString, normalizeCountry, normalizeIceCaseNumber, normalizeJudgeOrdered, normalizePenpal, normalizeLocNote, normalizeHabeasNotes, normalizeFacilityName, normalizeAgencyName, NormalizedEntity, ExtractedDetainee, ExtractedDetention, ExtractedLegal, ExtractedCorrespondence } from './normalizer';
import { resolveLookupIds, lookupId, parseOptionalInt, insertHabeasRecords } from './lookupResolver';

export { normalizeDateString };

export type MatchType =
  | 'EXACT_DUPLICATE'
  | 'STAY_UPDATE'
  | 'REPEAT_BOOKING'
  | 'AMBIGUOUS_MATCH'
  | 'KEY_CONFLICT';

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
  jacket_number: string | null;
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
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  days_in_gcj?: string | null;
  days_prior_facility?: number | string | null;
  came_from?: string | null;
  sent_to?: string | null;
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

export interface CuratedDecision {
  id: string; // matches FlaggedRecord.id
  rowIndex: number;
  action: 'merge' | 'create_new' | 'skip';
  chosenSource: 'existing' | 'incoming' | 'custom';
  targetDetaineeId?: string;
  targetDetentionId?: string;
  detaineeOverrides?: Record<string, string | null>;
  detentionOverrides?: Record<string, string | null>;
  incomingRow: Record<string, any>;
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
  insertedDetainees: number;
  updatedDetainees: number;
  insertedDetentions: number;
  updatedDetentions: number;
  skippedRows: number;
  totalProcessed: number;
}

// ---------------------------------------------------------------------------
// Normalization Helpers (normalizeDateString re-exported from ./normalizer)
// ---------------------------------------------------------------------------

export function normalizeIdentifier(val: any): string | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim().toUpperCase();
  return str.length > 0 ? str : null;
}

export function normalizeName(val: any): string | null {
  if (val === undefined || val === null) return null;
  const str = String(val).trim().toLowerCase().replace(/\s+/g, ' ');
  return str.length > 0 ? str : null;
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

  addField('jacket_number', 'Jacket Number', existingDetainee?.jacket_number, incomingDetainee.jacket_number);
  addField('name', 'Full Name', existingDetainee?.name, incomingDetainee.name);
  addField('age', 'Age', existingDetainee?.age, incomingDetainee.age);
  addField('race', 'Race', existingDetainee?.race, incomingDetainee.race);
  addField('sex', 'Sex / Gender', existingDetainee?.sex, incomingDetainee.sex);
  addField('country', 'Country of Origin', existingDetainee?.country, incomingDetainee.country);
  addField('ice_case_number', 'ICE A# / Case #', existingDetainee?.ice_case_number, incomingDetainee.ice_case_number);

  addField('book_date_gcj', 'Booking Date', existingDetention?.book_date_gcj, incomingDetention.book_date_gcj);
  addField('departure_date', 'Departure Date', existingDetention?.departure_date, incomingDetention.departure_date);
  addField('days_prior_facility', 'Days Prior Facility', existingDetention?.days_prior_facility, incomingDetention.days_prior_facility);
  addField('cell', 'Cell / Pod', existingDetention?.cell, incomingDetention.cell);
  addField('came_from', 'Came From', existingDetention?.came_from, incomingDetention.came_from);
  addField('sent_to', 'Sent To', existingDetention?.sent_to, incomingDetention.sent_to);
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
  jackets: string[],
  iceNumbers: string[],
  names: string[]
): Promise<ExistingDetaineeRef[]> {
  const candidates: ExistingDetaineeRef[] = [];
  const CHUNK = 30;

  // Query by Jacket Numbers
  for (let i = 0; i < jackets.length; i += CHUNK) {
    const chunk = jackets.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT * FROM detainees WHERE jacket_number IN (${placeholders})`)
      .bind(...chunk)
      .all();
    if (res.results) candidates.push(...(res.results as any[]));
  }

  // Query by ICE Numbers
  for (let i = 0; i < iceNumbers.length; i += CHUNK) {
    const chunk = iceNumbers.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT * FROM detainees WHERE ice_case_number IN (${placeholders})`)
      .bind(...chunk)
      .all();
    if (res.results) candidates.push(...(res.results as any[]));
  }

  // Query by Names
  for (let i = 0; i < names.length; i += CHUNK) {
    const chunk = names.slice(i, i + CHUNK).map(n => n.toLowerCase().trim());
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
        SELECT d.id, d.detainee_id, d.book_date_gcj, d.departure_date, d.cell, d.days_prior_facility,
               f_from.name AS came_from,
               f_to.name AS sent_to,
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
  const jacketsSet = new Set<string>();
  const iceSet = new Set<string>();
  const namesSet = new Set<string>();

  // 1. In-batch normalization and key collection
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const entity = normalizeSpreadsheetRow(row);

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

    if (entity.detainee.jacket_number) {
      jacketsSet.add(entity.detainee.jacket_number.trim());
    }
    if (entity.detainee.ice_case_number) {
      iceSet.add(entity.detainee.ice_case_number.trim());
    }
    if (entity.detainee.name) {
      namesSet.add(entity.detainee.name.trim().toLowerCase());
    }
  }

  // 2. Pre-fetch existing candidates from D1
  const candidateDetainees = await fetchCandidateDetainees(
    db,
    Array.from(jacketsSet),
    Array.from(iceSet),
    Array.from(namesSet)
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

    const normJacket = normalizeIdentifier(detainee.jacket_number);
    const normIce = normalizeIdentifier(detainee.ice_case_number);
    const normName = normalizeName(detainee.name);
    const normCountry = normalizeName(detainee.country);

    // Look for matching candidate in DB
    let matchedDetainee: ExistingDetaineeRef | null = null;
    let matchQuality: 'jacket' | 'ice' | 'name_country' | null = null;

    // Check Jacket #
    if (normJacket) {
      matchedDetainee = candidateDetainees.find(cd => normalizeIdentifier(cd.jacket_number) === normJacket) || null;
      if (matchedDetainee) matchQuality = 'jacket';
    }

    // Check ICE Case #
    if (!matchedDetainee && normIce) {
      matchedDetainee = candidateDetainees.find(cd => normalizeIdentifier(cd.ice_case_number) === normIce) || null;
      if (matchedDetainee) matchQuality = 'ice';
    }

    // Check Name + Country
    if (!matchedDetainee && normName && normCountry) {
      matchedDetainee = candidateDetainees.find(cd => {
        return normalizeName(cd.name) === normName && normalizeName(cd.country) === normCountry;
      }) || null;
      if (matchedDetainee) matchQuality = 'name_country';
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

    // Check demographic consistency for jacket match
    let isConflict = false;
    if (matchQuality === 'jacket' && normName && matchedDetainee.name) {
      const dbNormName = normalizeName(matchedDetainee.name);
      // Check if names have any token overlap
      const incomingTokens = (normName || '').split(' ');
      const dbTokens = (dbNormName || '').split(' ');
      const hasTokenOverlap = incomingTokens.some(t => t.length > 2 && dbTokens.includes(t));
      const sexDiffers = detainee.sex && matchedDetainee.sex && detainee.sex.toUpperCase() !== matchedDetainee.sex.toUpperCase();

      if (!hasTokenOverlap && sexDiffers) {
        isConflict = true;
      }
    }

    // Find if a detention stay with the same booking date already exists
    let matchingStay: ExistingDetentionRef | null = null;
    if (incomingBookDate) {
      matchingStay = existingStays.find(s => normalizeDateString(s.book_date_gcj) === incomingBookDate) || null;
    } else if (existingStays.length === 1 && !detention.departure_date) {
      // If only one stay exists and incoming has no book date, compare with that single stay
      matchingStay = existingStays[0];
    }

    const existingCharges = matchingStay?.charges_summary
      ? matchingStay.charges_summary.split(' ;; ').map(c => c.trim()).filter(Boolean)
      : [];
    const existingCorr = correspondenceByDetainee.get(matchedDetainee.id) || null;
    const comparedStay = matchingStay || (existingStays[0] || null);

    const diffs = computeFieldDiffs(
      matchedDetainee,
      comparedStay,
      existingCharges,
      existingCorr,
      detainee,
      detention,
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
      reason = `Jacket #${detainee.jacket_number} matches an existing detainee (${matchedDetainee.name}), but names and demographic details strongly conflict. Jacket number may have been recycled.`;
      suggestedAction = 'create_new';
      conflictsCount++;
    } else if (matchQuality === 'name_country' && !normJacket && !normIce) {
      matchType = 'AMBIGUOUS_MATCH';
      severity = 'warning';
      reason = `Name (${matchedDetainee.name}) and Country (${detainee.country}) match an existing detainee, but Jacket # and ICE A# are not present for deterministic verification.`;
      suggestedAction = 'merge';
      ambiguousCount++;
    } else if (matchingStay) {
      // Same stay booking date
      const hasChanges = diffs.some(d => d.status === 'added' || d.status === 'changed');
      if (!hasChanges) {
        matchType = 'EXACT_DUPLICATE';
        severity = 'info';
        reason = `Identical record already exists in database for Jacket #${matchedDetainee.jacket_number || 'N/A'} (Booking Date: ${matchingStay.book_date_gcj || 'N/A'}). No new fields detected.`;
        suggestedAction = 'skip';
        exactDuplicatesCount++;
      } else {
        matchType = 'STAY_UPDATE';
        severity = 'warning';
        reason = `Existing detention stay found for Booking Date ${matchingStay.book_date_gcj || 'N/A'}. Incoming record contains new or updated fields.`;
        suggestedAction = 'merge';
        stayUpdatesCount++;
      }
    } else {
      // Repeat booking stay
      matchType = 'REPEAT_BOOKING';
      severity = 'info';
      reason = `Detainee profile exists (${matchedDetainee.name}, Jacket: ${matchedDetainee.jacket_number || 'N/A'}), but booking date (${incomingBookDate || 'Unknown'}) is new. Represents a repeat stay / recidivism.`;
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
// Curated Ingestion Commit Pipeline
// ---------------------------------------------------------------------------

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
  const sanitizedCleanRows = cleanRows.map((item) => {
    if (typeof item.rawJson === 'string') {
      try {
        const parsed = JSON.parse(item.rawJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            rowIndex: item.rowIndex,
            normalized: normalizeSpreadsheetRow(parsed),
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
    return {
      rowIndex: item.rowIndex,
      rawJson: safeRawJson,
      normalized: {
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
          sent_to: normalizeFacilityName(dt.sent_to),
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
      } as NormalizedEntity
    };
  });

  const normalizedDecisions: (NormalizedEntity | null)[] = curatedDecisions.map((decision) =>
    decision.action === 'skip' ? null : normalizeSpreadsheetRow(decision.incomingRow)
  );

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
    resolveLookupIds(db, 'facilities', facilityNames),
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

  const existingCorrByDetainee = new Map<string, { id: number; penpal: string | null; loc_note: string | null }>();
  for (let i = 0; i < mergeTargetDetaineeIds.length; i += 90) {
    const chunk = mergeTargetDetaineeIds.slice(i, i + 90);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`
        SELECT id, detainee_id, penpal, loc_note
        FROM correspondence
        WHERE detainee_id IN (${placeholders})
          AND COALESCE(is_active, 1) = 1
        ORDER BY id DESC
      `)
      .bind(...chunk)
      .all<{ id: number; detainee_id: string; penpal: string | null; loc_note: string | null }>();
    for (const row of results || []) {
      if (row && !existingCorrByDetainee.has(row.detainee_id)) {
        existingCorrByDetainee.set(row.detainee_id, {
          id: row.id,
          penpal: row.penpal ?? null,
          loc_note: row.loc_note ?? null
        });
      }
    }
  }

  // 1. Process Clean Rows (All new detainees)
  for (let i = 0; i < sanitizedCleanRows.length; i++) {
    const item = sanitizedCleanRows[i];
    const { normalized, rawJson, rowIndex } = item;
    const dynamicId = `rec_${crypto.randomUUID()}`;
    const d = normalized.detainee;
    const dt = normalized.detention;

    const detaineeId = `det_${crypto.randomUUID()}`;
    const detentionId = `dtn_${crypto.randomUUID()}`;

    // Staging record
    statements.push(
      db.prepare(
        'INSERT INTO dynamic_records (id, category, data_json, created_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)'
      ).bind(dynamicId, category, rawJson)
    );

    // Insert detainee
    statements.push(
      db.prepare(`
        INSERT INTO detainees (id, jacket_number, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `).bind(
        detaineeId,
        d.jacket_number || null,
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
        INSERT INTO detentions (id, detainee_id, category, book_date_gcj, departure_date, cell, days_prior_facility, came_from, sent_to, delivering_agency, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).bind(
        detentionId,
        detaineeId,
        category,
        dt.book_date_gcj || null,
        dt.departure_date || null,
        dt.cell || null,
        parseOptionalInt(dt.days_prior_facility),
        lookupId(facilityMap, dt.came_from),
        lookupId(facilityMap, dt.sent_to),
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
    const habeusId = cleanHabeasIds[i];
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
    if (normalized.correspondence?.penpal || normalized.correspondence?.loc_note) {
      statements.push(
        db.prepare('INSERT INTO correspondence (detainee_id, penpal, loc_note, is_active, assigned_at) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)').bind(
          detaineeId,
          normalized.correspondence.penpal || null,
          normalized.correspondence.loc_note || null
        )
      );
    }
  }

  // 2. Process Curated Decisions
  for (let idx = 0; idx < curatedDecisions.length; idx++) {
    const decision = curatedDecisions[idx];
    const { action, targetDetaineeId, targetDetentionId, incomingRow, rowIndex } = decision;

    if (action === 'skip') {
      skippedRows++;
      continue;
    }

    const normalized = normalizedDecisions[idx]!;
    const d = normalized.detainee;
    const dt = normalized.detention;
    const rawJson = JSON.stringify(incomingRow);
    const dynamicId = `rec_${crypto.randomUUID()}`;

    // Raw staging
    statements.push(
      db.prepare(
        'INSERT INTO dynamic_records (id, category, data_json, created_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)'
      ).bind(dynamicId, category, rawJson)
    );

    if (action === 'create_new') {
      // Split / Create as completely new person
      const newDetaineeId = `det_${crypto.randomUUID()}`;
      const newDetentionId = `dtn_${crypto.randomUUID()}`;

      statements.push(
        db.prepare(`
          INSERT INTO detainees (id, jacket_number, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).bind(
          newDetaineeId,
          d.jacket_number || null,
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
          INSERT INTO detentions (id, detainee_id, category, book_date_gcj, departure_date, cell, days_prior_facility, came_from, sent_to, delivering_agency, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).bind(
          newDetentionId,
          newDetaineeId,
          category,
          dt.book_date_gcj || null,
          dt.departure_date || null,
          dt.cell || null,
          parseOptionalInt(dt.days_prior_facility),
          lookupId(facilityMap, dt.came_from),
          lookupId(facilityMap, dt.sent_to),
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

      if (normalized.correspondence?.penpal || normalized.correspondence?.loc_note) {
        statements.push(
          db.prepare('INSERT INTO correspondence (detainee_id, penpal, loc_note, is_active, assigned_at) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)').bind(
            newDetaineeId,
            normalized.correspondence.penpal || null,
            normalized.correspondence.loc_note || null
          )
        );
      }
    } else if (action === 'merge' && targetDetaineeId) {
      // Merge with existing detainee
      statements.push(
        db.prepare(`
          UPDATE detainees SET
            jacket_number = COALESCE(?, jacket_number),
            name = COALESCE(?, name),
            age = COALESCE(?, age),
            race = COALESCE(?, race),
            sex = COALESCE(?, sex),
            country = COALESCE(?, country),
            ice_case_number = COALESCE(?, ice_case_number),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(
          d.jacket_number || null,
          d.name || null,
          d.age || null,
          d.race || null,
          d.sex || null,
          d.country || null,
          d.ice_case_number || null,
          targetDetaineeId
        )
      );
      updatedDetainees++;

      const habeusId = decisionHabeasIds[idx];

      if (targetDetentionId) {
        // Update existing detention stay (ownership already verified above; AND detainee_id = ? enforced as defense-in-depth)
        statements.push(
          db.prepare(`
            UPDATE detentions SET
              departure_date = COALESCE(?, departure_date),
              cell = COALESCE(?, cell),
              days_prior_facility = COALESCE(?, days_prior_facility),
              came_from = COALESCE(?, came_from),
              sent_to = COALESCE(?, sent_to),
              delivering_agency = COALESCE(?, delivering_agency)
            WHERE id = ? AND detainee_id = ?
          `).bind(
            dt.departure_date || null,
            dt.cell || null,
            parseOptionalInt(dt.days_prior_facility),
            lookupId(facilityMap, dt.came_from),
            lookupId(facilityMap, dt.sent_to),
            lookupId(agencyMap, dt.delivering_agency),
            targetDetentionId,
            targetDetaineeId
          )
        );
        updatedDetentions++;

        // Add charges that don't already exist
        for (const ch of normalized.charges) {
          statements.push(
            db.prepare(`
              INSERT INTO charges (detention_id, charge_description)
              SELECT ?, ? WHERE NOT EXISTS (
                SELECT 1 FROM charges WHERE detention_id = ? AND charge_description = ?
              )
            `).bind(targetDetentionId, ch, targetDetentionId, ch)
          );
        }

        // Update or insert legal_proceedings + habeas for this stay
        if (normalized.legal?.judge_ordered || normalized.legal?.decision_date || habeusId !== null) {
          const existingLegalId = existingLegalByDetention.get(targetDetentionId);
          if (existingLegalId !== undefined) {
            statements.push(
              db.prepare(`
                UPDATE legal_proceedings SET
                  habeus_id = COALESCE(?, habeus_id),
                  judge_ordered = COALESCE(?, judge_ordered),
                  decision_date = COALESCE(?, decision_date)
                WHERE id = ?
              `).bind(
                habeusId,
                normalized.legal?.judge_ordered || null,
                normalized.legal?.decision_date || null,
                existingLegalId
              )
            );
          } else {
            statements.push(
              db.prepare(
                'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
              ).bind(
                targetDetentionId,
                habeusId,
                normalized.legal?.judge_ordered || null,
                normalized.legal?.decision_date || null
              )
            );
          }
        }
      } else {
        // Repeat booking stay for existing detainee
        const newDetentionId = `dtn_${crypto.randomUUID()}`;
        statements.push(
          db.prepare(`
            INSERT INTO detentions (id, detainee_id, category, book_date_gcj, departure_date, cell, days_prior_facility, came_from, sent_to, delivering_agency, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          `).bind(
            newDetentionId,
            targetDetaineeId,
            category,
            dt.book_date_gcj || null,
            dt.departure_date || null,
            dt.cell || null,
            parseOptionalInt(dt.days_prior_facility),
            lookupId(facilityMap, dt.came_from),
            lookupId(facilityMap, dt.sent_to),
            lookupId(agencyMap, dt.delivering_agency)
          )
        );
        insertedDetentions++;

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

      // Update or rotate correspondence (preserve old penpal as disabled history when changed)
      if (normalized.correspondence?.penpal || normalized.correspondence?.loc_note) {
        const existingCorr = existingCorrByDetainee.get(targetDetaineeId);
        const incomingPenpal = normalized.correspondence.penpal || null;
        const incomingLocNote = normalized.correspondence.loc_note || null;
        const oldPenpal = existingCorr?.penpal?.trim() ? existingCorr.penpal.trim() : null;

        if (existingCorr && incomingPenpal && oldPenpal && oldPenpal.toLowerCase() !== incomingPenpal.toLowerCase()) {
          // Penpal changed: disable previous active penpal row and insert new active assignment
          statements.push(
            db.prepare(
              'UPDATE correspondence SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1'
            ).bind(targetDetaineeId)
          );
          statements.push(
            db.prepare(
              'INSERT INTO correspondence (detainee_id, penpal, loc_note, is_active, assigned_at) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)'
            ).bind(
              targetDetaineeId,
              incomingPenpal,
              incomingLocNote || existingCorr.loc_note || null
            )
          );
          existingCorrByDetainee.set(targetDetaineeId, {
            id: existingCorr.id,
            penpal: incomingPenpal,
            loc_note: incomingLocNote || existingCorr.loc_note || null
          });
        } else if (existingCorr) {
          statements.push(
            db.prepare(`
              UPDATE correspondence SET
                penpal = COALESCE(?, penpal),
                loc_note = COALESCE(?, loc_note)
              WHERE id = ?
            `).bind(
              incomingPenpal,
              incomingLocNote,
              existingCorr.id
            )
          );
        } else {
          statements.push(
            db.prepare(
              'INSERT INTO correspondence (detainee_id, penpal, loc_note, is_active, assigned_at) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)'
            ).bind(
              targetDetaineeId,
              incomingPenpal,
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

  return {
    success: true,
    insertedDetainees,
    updatedDetainees,
    insertedDetentions,
    updatedDetentions,
    skippedRows,
    totalProcessed: cleanRows.length + curatedDecisions.length
  };
}
