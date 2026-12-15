-- ============================================================================
-- Migration 0011: Dedicated Location / Former Penpal Note on Correspondence
-- Keeps prior-facility notes and former penpals (VSTACK locnote/former penpal)
-- separate from active GCJ penpal counts.
-- ============================================================================

ALTER TABLE correspondence ADD COLUMN loc_note TEXT;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0011_correspondence_loc_note.sql');
