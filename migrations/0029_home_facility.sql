-- ============================================================================
-- Migration 0029: Home ("Here") Tracked Facility Representation
-- Adds `is_home` to canonical `facilities`, enforces at most one Home Facility
-- via a partial unique index, and seeds a default "This Facility" canonical
-- entry until an Administrator renames or designates an existing facility.
-- ============================================================================

ALTER TABLE facilities ADD COLUMN is_home INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_facilities_single_home
ON facilities(is_home) WHERE is_home = 1;

-- If a row literally named "This Facility" already exists, promote it; otherwise seed it.
UPDATE facilities
SET is_home = 1
WHERE LOWER(TRIM(name)) = 'this facility'
  AND NOT EXISTS (SELECT 1 FROM facilities WHERE is_home = 1);

INSERT INTO facilities (name, is_home)
SELECT 'This Facility', 1
WHERE NOT EXISTS (SELECT 1 FROM facilities WHERE is_home = 1);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0029_home_facility.sql');
