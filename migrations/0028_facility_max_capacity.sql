-- ============================================================================
-- Migration 0028: Facility Maximum Capacity
-- Adds an optional user-configured `max_capacity` integer column to canonical
-- `facilities` rows to record publicly known facility capacity.
-- ============================================================================

ALTER TABLE facilities ADD COLUMN max_capacity INTEGER;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0028_facility_max_capacity.sql');
