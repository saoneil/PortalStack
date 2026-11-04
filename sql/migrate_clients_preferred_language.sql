-- Per-client portal UI language preference (en, es, fr, it, ja, pl, nl, ms, ru, am).
ALTER TABLE clients
  ADD COLUMN preferred_language VARCHAR(8) NULL DEFAULT 'en';
