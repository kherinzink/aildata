-- ============================================================================
-- Migration 0026: Structured Destination (exit_outcome, sent_to_note) & Facility Aliases
-- Separates physical destination facilities (`sent_to` FK -> facilities) from
-- exit outcomes (`exit_outcome`) and free-text destination/exit notes (`sent_to_note`),
-- and adds a `facility_aliases` table for persistent case-insensitive alias resolution
-- across both `came_from` and `sent_to`.
-- ============================================================================

ALTER TABLE detentions ADD COLUMN exit_outcome TEXT;
ALTER TABLE detentions ADD COLUMN sent_to_note TEXT;

CREATE INDEX IF NOT EXISTS idx_detentions_exit_outcome ON detentions(exit_outcome);

CREATE TABLE IF NOT EXISTS facility_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alias_norm TEXT NOT NULL UNIQUE,
    facility_id INTEGER NOT NULL,
    created_by_user_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(facility_id) REFERENCES facilities(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_facility_aliases_facility ON facility_aliases(facility_id);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0026_destination_and_facility_aliases.sql');
