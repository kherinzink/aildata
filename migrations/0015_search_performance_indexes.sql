-- ============================================================================
-- Migration 0015: Search Performance Indexes
-- Eliminates O(N^2) full table scan on legal_proceedings and temp B-tree sort
-- on latest-detention lookup during GET /api/detainees?search=... queries.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_legal_proceedings_detention_id ON legal_proceedings(detention_id);
CREATE INDEX IF NOT EXISTS idx_legal_proceedings_habeus_id ON legal_proceedings(habeus_id);
CREATE INDEX IF NOT EXISTS idx_detentions_detainee_book ON detentions(detainee_id, book_date_gcj DESC);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0015_search_performance_indexes.sql');
