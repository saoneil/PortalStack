DROP PROCEDURE IF EXISTS sp_applog;

DELIMITER //
CREATE PROCEDURE sp_applog()
BEGIN
  SELECT
    al.id,
    CONVERT_TZ(al.log_datetime, '+00:00', '-03:00') AS log_datetime,
    DATE(CONVERT_TZ(al.log_datetime, '+00:00', '-03:00')) AS log_date,
    COALESCE(al.ip_address, 'UNKNOWN') AS ip_address,
    CASE WHEN al.ip_address = '163.120.96.153' THEN 1 ELSE 0 END AS me,
    COALESCE(al.user_id, 'UNKNOWN') AS user_id,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.page')), 'null') AS page,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.action')), 'null') AS action,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.description')), 'null') AS description,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.eventId')), 'null') AS event_id,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.client')), 'null') AS client,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.checkout_type')), 'null') AS checkout_type,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.language')), 'null') AS language,
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(al.interaction_log, '$.paypal_url')), 'null') AS paypal_url,
    al.interaction_log AS raw_json
  FROM app_log al
  ORDER BY al.log_datetime DESC;
END //
DELIMITER ;
