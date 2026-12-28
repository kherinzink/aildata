-- ============================================================================
-- Migration 0025: Penpal Groups
-- Color-themed groups linking penpals with their penpal coordinators.
-- - A penpal belongs to at most one group (enforced in the worker on assignment).
-- - A penpal coordinator may belong to / lead multiple groups.
-- - Coordinators only see detainees actively matched to members of their groups.
-- ============================================================================

CREATE TABLE IF NOT EXISTS penpal_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    created_by_user_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_penpal_groups_name ON penpal_groups(LOWER(name));

CREATE TABLE IF NOT EXISTS penpal_group_members (
    group_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    added_by_user_id TEXT,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY(group_id) REFERENCES penpal_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES user(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_penpal_group_members_user ON penpal_group_members(user_id, group_id);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0025_penpal_groups.sql');
