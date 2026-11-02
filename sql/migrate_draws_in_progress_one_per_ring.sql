-- One in-progress division per scoring ring (app_url).
-- Combined scoring apps also apply this via ensureDrawsInProgressTable().
-- Keep DROP/ADD PRIMARY KEY in one ALTER (sql_require_primary_key).

DELETE FROM draws_in_progress
WHERE app_url IS NULL OR TRIM(app_url) = '';

DELETE dip FROM draws_in_progress dip
INNER JOIN draws_in_progress newer
  ON newer.app_url = dip.app_url
 AND (
   newer.updated_at > dip.updated_at
   OR (
     newer.updated_at = dip.updated_at
     AND newer.draw_id > dip.draw_id
   )
 );

-- Drop legacy non-unique app index if present (ignore error if missing):
-- ALTER TABLE draws_in_progress DROP INDEX idx_draws_in_progress_app;

ALTER TABLE draws_in_progress
  DROP PRIMARY KEY,
  MODIFY app_url VARCHAR(512) NOT NULL,
  ADD PRIMARY KEY (app_url);

-- Optional if missing:
-- ALTER TABLE draws_in_progress ADD KEY idx_draws_in_progress_draw (draw_id);
