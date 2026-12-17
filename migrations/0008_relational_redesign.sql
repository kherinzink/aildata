-- ============================================================================
-- Migration: 0008_relational_redesign.sql
-- Implements relational redesign: facilities, agencies, habeas lookup tables & updated detentions/legal fields
-- ============================================================================

CREATE TABLE IF NOT EXISTS facilities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS agencies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS habeas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notes TEXT NOT NULL
);
