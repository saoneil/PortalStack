-- Per-event toggle controlling whether saved results are shown on the public event tile.
ALTER TABLE events
  ADD COLUMN results_visible TINYINT(1) NOT NULL DEFAULT 0;
