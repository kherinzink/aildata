/**
 * Lookup Table & Relational Helper Utilities
 * Resolves normalized text values (facilities, agencies, habeas notes)
 * to integer primary keys for foreign key references in detentions and legal_proceedings.
 */

const ALLOWED_LOOKUP_TABLES = new Set<'facilities' | 'agencies'>(['facilities', 'agencies']);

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
  rawNames: Iterable<string | null | undefined>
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

  const namesList = Array.from(uniqueNames);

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

  return nameToId;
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
