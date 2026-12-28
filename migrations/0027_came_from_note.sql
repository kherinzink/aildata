-- ============================================================================
-- Migration 0027: Companion Origin Notes (came_from_note & came_from_note_reviewed)
-- Gives `detentions.came_from` the exact same text-note companion and lossless
-- unmapping symmetry as `sent_to` / `sent_to_note`, allowing facilities and
-- origin notes to coexist and unmapped Came From entries to be triaged without
-- ever destroying text references.
-- ============================================================================

ALTER TABLE detentions ADD COLUMN came_from_note TEXT;
ALTER TABLE detentions ADD COLUMN came_from_note_reviewed INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0027_came_from_note.sql');
