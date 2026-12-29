/**
 * Lookup Table & Relational Helper Utilities
 * Resolves normalized text values (facilities, agencies, habeas notes)
 * to integer primary keys for foreign key references in detentions and legal_proceedings.
 */

import { normalizeFacilityAliasKey } from './normalizer';

const ALLOWED_LOOKUP_TABLES = new Set<'facilities' | 'agencies'>(['facilities', 'agencies']);

export interface CanonicalFacilityRef {
  id: number;
  name: string;
}

/**
 * Loads all canonical `facilities` and `facility_aliases` into a single case-insensitive
 * map (`alias_norm -> { id, name }`) used by ingestion classification and lookup resolution.
 */
export async function loadFacilityAliasMap(db: D1Database): Promise<Map<string, CanonicalFacilityRef>> {
  const map = new Map<string, CanonicalFacilityRef>();
  const [facRes, aliasRes] = await Promise.all([
    db.prepare('SELECT id, name FROM facilities ORDER BY id ASC').all<{ id: number; name: string }>(),
    db
      .prepare(
        `SELECT fa.alias_norm, f.id, f.name
         FROM facility_aliases fa
         INNER JOIN facilities f ON f.id = fa.facility_id`
      )
      .all<{ alias_norm: string; id: number; name: string }>()
      .catch(() => ({ results: [] as Array<{ alias_norm: string; id: number; name: string }> })),
  ]);

  for (const row of facRes.results || []) {
    if (!row?.name) continue;
    const key = normalizeFacilityAliasKey(row.name);
    if (key && !map.has(key)) {
      map.set(key, { id: row.id, name: row.name });
    }
  }
  for (const row of aliasRes.results || []) {
    if (!row?.alias_norm || !row?.name) continue;
    const key = normalizeFacilityAliasKey(row.alias_norm);
    if (key && !map.has(key)) {
      map.set(key, { id: row.id, name: row.name });
    }
  }
  return map;
}

function assertValidLookupTable(table: 'facilities' | 'agencies'): void {
  if (!ALLOWED_LOOKUP_TABLES.has(table)) {
    throw new Error(`Invalid lookup table: ${String(table)}`);
  }
}

export function parseOptionalInt(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  const parsed = parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Batch-inserts any missing names into `facilities` or `agencies` using INSERT OR IGNORE,
 * then resolves and returns a Map<trimmedName, id>.
 */
export async function resolveLookupIds(
  db: D1Database,
  table: 'facilities' | 'agencies',
  rawNames: Iterable<string | null | undefined>,
  preloadedFacilityAliases?: Map<string, CanonicalFacilityRef>
): Promise<Map<string, number>> {
  assertValidLookupTable(table);
  const uniqueNames = new Set<string>();
  for (const raw of rawNames) {
    if (raw !== null && raw !== undefined) {
      const trimmed = String(raw).trim();
      if (trimmed) uniqueNames.add(trimmed);
    }
  }

  const nameToId = new Map<string, number>();
  if (uniqueNames.size === 0) return nameToId;

  let unresolvedNames: string[];
  if (table === 'facilities') {
    const aliasMap = preloadedFacilityAliases ?? (await loadFacilityAliasMap(db));
    const missingByLower = new Map<string, string>();
    for (const rawName of uniqueNames) {
      const key = normalizeFacilityAliasKey(rawName);
      const hit = aliasMap.get(key);
      if (hit) {
        nameToId.set(rawName, hit.id);
        nameToId.set(hit.name, hit.id);
      } else if (!missingByLower.has(key)) {
        missingByLower.set(key, rawName);
      }
    }
    unresolvedNames = Array.from(missingByLower.values());
    // Also map case variants of newly inserted names back to their resolved IDs below
    if (unresolvedNames.length === 0) return nameToId;
  } else {
    unresolvedNames = Array.from(uniqueNames);
  }

  const namesList = unresolvedNames;

  // 1. Insert any missing entries in safe batch chunks
  const INSERT_CHUNK = 80;
  for (let i = 0; i < namesList.length; i += INSERT_CHUNK) {
    const chunk = namesList.slice(i, i + INSERT_CHUNK);
    const stmts = chunk.map((name) =>
      db.prepare(`INSERT OR IGNORE INTO ${table} (name) VALUES (?)`).bind(name)
    );
    await db.batch(stmts);
  }

  // 2. Fetch back IDs in chunks respecting SQLite/D1 bind variable limits
  const SELECT_CHUNK = 50;
  for (let i = 0; i < namesList.length; i += SELECT_CHUNK) {
    const chunk = namesList.slice(i, i + SELECT_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT id, name FROM ${table} WHERE name IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: number; name: string }>();

    for (const row of res.results || []) {
      nameToId.set(row.name, row.id);
    }
  }

  // For facilities, map any case-variant spellings from this batch to the canonical ID
  if (table === 'facilities') {
    const lowerToId = new Map<string, number>();
    for (const [name, id] of nameToId.entries()) {
      lowerToId.set(normalizeFacilityAliasKey(name), id);
    }
    for (const rawName of uniqueNames) {
      if (!nameToId.has(rawName)) {
        const hitId = lowerToId.get(normalizeFacilityAliasKey(rawName));
        if (hitId !== undefined) nameToId.set(rawName, hitId);
      }
    }
  }

  return nameToId;
}

/**
 * Looks up an existing canonical facility by exact canonical name or saved alias
 * WITHOUT creating a new row. Returns `{ id, name }` or `null`.
 */
export async function findExistingFacility(
  db: D1Database,
  rawName: string | null | undefined
): Promise<CanonicalFacilityRef | null> {
  if (rawName === null || rawName === undefined) return null;
  const trimmed = String(rawName).trim();
  if (!trimmed) return null;

  const aliasKey = normalizeFacilityAliasKey(trimmed);
  if (!aliasKey) return null;

  // Single-round-trip lookup keeping canonical `facilities.name` (priority 0) authoritative over `facility_aliases` (priority 1)
  try {
    const row = await db
      .prepare(
        `SELECT id, name
         FROM (
           SELECT id, name, 0 AS priority
           FROM facilities
           WHERE LOWER(TRIM(name)) = ?
           UNION ALL
           SELECT f.id, f.name, 1 AS priority
           FROM facility_aliases fa
           INNER JOIN facilities f ON f.id = fa.facility_id
           WHERE fa.alias_norm = ?
         )
         ORDER BY priority ASC, id ASC
         LIMIT 1`
      )
      .bind(aliasKey, aliasKey)
      .first<{ id: number; name: string }>();
    return row?.id ? { id: Number(row.id), name: row.name } : null;
  } catch {
    // Fallback if facility_aliases table is absent on an unmigrated DB
    const existingFac = await db
      .prepare('SELECT id, name FROM facilities WHERE LOWER(TRIM(name)) = ? ORDER BY id ASC LIMIT 1')
      .bind(aliasKey)
      .first<{ id: number; name: string }>();
    return existingFac?.id ? { id: Number(existingFac.id), name: existingFac.name } : null;
  }
}

/**
 * Convenience resolver for a single facility or agency name (e.g. inline PATCH updates).
 */
export async function resolveSingleLookupId(
  db: D1Database,
  table: 'facilities' | 'agencies',
  rawName: string | null | undefined
): Promise<number | null> {
  assertValidLookupTable(table);
  if (rawName === null || rawName === undefined) return null;
  const trimmed = String(rawName).trim();
  if (!trimmed) return null;

  if (table === 'facilities') {
    const aliasKey = normalizeFacilityAliasKey(trimmed);
    // Keep canonical `facilities.name` authoritative over aliases (consistent with `loadFacilityAliasMap`)
    const existingFac = await db
      .prepare('SELECT id FROM facilities WHERE LOWER(TRIM(name)) = ? ORDER BY id ASC LIMIT 1')
      .bind(aliasKey)
      .first<{ id: number }>();
    if (existingFac?.id) return existingFac.id;

    const aliasRow = await db
      .prepare(
        `SELECT f.id
         FROM facility_aliases fa
         INNER JOIN facilities f ON f.id = fa.facility_id
         WHERE fa.alias_norm = ?
         LIMIT 1`
      )
      .bind(aliasKey)
      .first<{ id: number }>()
      .catch(() => null);
    if (aliasRow?.id) return aliasRow.id;
  }

  await db.prepare(`INSERT OR IGNORE INTO ${table} (name) VALUES (?)`).bind(trimmed).run();
  const row = await db
    .prepare(`SELECT id FROM ${table} WHERE name = ?`)
    .bind(trimmed)
    .first<{ id: number }>();

  return row?.id ?? null;
}

/**
 * Helper to look up a trimmed value from a resolved lookup map.
 */
export function lookupId(
  map: Map<string, number>,
  rawName: string | null | undefined
): number | null {
  if (rawName === null || rawName === undefined) return null;
  const trimmed = String(rawName).trim();
  if (!trimmed) return null;
  return map.get(trimmed) ?? null;
}

/**
 * Batch-inserts non-empty habeas notes into `habeas` and returns an array of inserted IDs
 * aligned with the input list (null for empty/missing notes).
 */
export async function insertHabeasRecords(
  db: D1Database,
  notesList: (string | null | undefined)[]
): Promise<(number | null)[]> {
  const resultIds: (number | null)[] = new Array(notesList.length).fill(null);
  const nonEmptyEntries: { idx: number; note: string }[] = [];

  for (let i = 0; i < notesList.length; i++) {
    const raw = notesList[i];
    if (raw !== null && raw !== undefined) {
      const trimmed = String(raw).trim();
      if (trimmed) {
        nonEmptyEntries.push({ idx: i, note: trimmed });
      }
    }
  }

  if (nonEmptyEntries.length === 0) return resultIds;

  const CHUNK = 80;
  for (let i = 0; i < nonEmptyEntries.length; i += CHUNK) {
    const chunk = nonEmptyEntries.slice(i, i + CHUNK);
    const stmts = chunk.map((entry) =>
      db.prepare('INSERT INTO habeas (notes) VALUES (?) RETURNING id').bind(entry.note)
    );
    const batchResults = await db.batch<{ id: number }>(stmts);
    for (let j = 0; j < chunk.length; j++) {
      const inserted = batchResults[j]?.results?.[0];
      if (inserted && typeof inserted.id === 'number') {
        resultIds[chunk[j].idx] = inserted.id;
      }
    }
  }

  return resultIds;
}
