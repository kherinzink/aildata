-- ============================================================================
-- Migration: 0009_analytics_indexes.sql
-- Composite covering index for historical census & net-flow time-series queries
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_detentions_book_dep ON detentions(book_date_gcj, departure_date);
