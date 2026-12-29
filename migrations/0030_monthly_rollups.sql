-- Migration 0030: Permanent Zero-PII Monthly Rollups & Home Capacity History on Daily Rollups
-- Captures longitudinal monthly detention flows, exit outcomes, LOS/wait medians, 4-year age groups,
-- demographic/agency breakdowns (with <5 small cells collapsed into "Other (<5)"), penpal coverage,
-- tracked home facility capacity ceiling, and aggregate support totals in integer cents before the
-- 3-year retention purge removes individual records.

ALTER TABLE aggregate_rollups ADD COLUMN home_max_capacity INTEGER;

CREATE TABLE IF NOT EXISTS monthly_rollups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL UNIQUE,
    bookings_count INTEGER NOT NULL DEFAULT 0,
    departures_count INTEGER NOT NULL DEFAULT 0,
    active_end_of_month INTEGER NOT NULL DEFAULT 0,
    with_penpal_end_of_month INTEGER NOT NULL DEFAULT 0,
    home_max_capacity INTEGER,
    los_median_days REAL,
    los_p75_days REAL,
    post_decision_wait_median_days REAL,
    exit_outcomes_json TEXT NOT NULL DEFAULT '{}',
    by_age_group_json TEXT NOT NULL DEFAULT '{}',
    by_country_json TEXT NOT NULL DEFAULT '{}',
    by_agency_json TEXT NOT NULL DEFAULT '{}',
    support_totals_cents_json TEXT NOT NULL DEFAULT '{}',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_monthly_rollups_month ON monthly_rollups(month DESC);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0030_monthly_rollups.sql');
