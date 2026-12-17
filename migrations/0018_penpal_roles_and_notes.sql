-- ============================================================================
-- Migration 0018: Penpal User Linking & Correspondence Check-In Notes
-- Supports the `penpal` and `penpal_coordinator` roles by:
--   1. Linking correspondence rows to registered user accounts via penpal_user_id
--      (nullable to retain full compatibility with legacy/free-text penpal names).
--   2. Adding a dated correspondence_notes log so penpals and coordinators can
--      record outreach updates without overwriting legacy loc_note values.
-- ============================================================================

ALTER TABLE correspondence ADD COLUMN penpal_user_id TEXT REFERENCES user(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_correspondence_penpal_user
  ON correspondence(penpal_user_id, is_active);

CREATE TABLE IF NOT EXISTS correspondence_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detainee_id TEXT NOT NULL,
    correspondence_id INTEGER,
    author_user_id TEXT,
    author_email TEXT,
    author_name TEXT,
    note TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(correspondence_id) REFERENCES correspondence(id) ON DELETE SET NULL,
    FOREIGN KEY(author_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_correspondence_notes_detainee
  ON correspondence_notes(detainee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_correspondence_notes_author
  ON correspondence_notes(author_user_id);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0018_penpal_roles_and_notes.sql');
