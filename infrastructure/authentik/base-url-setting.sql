-- The Base URL system setting of a stack already on authentik 2026.11 or later, read-only
-- (deploy-stack.sh, base_url_setting_check): one line, `<state>:<md5>`, the state `empty`, `valid` or
-- `invalid` after authentik's own normalization (whitespace around, then trailing slashes, dropped),
-- with the md5 of the normalized value so no value leaves the database. The expression is
-- ak_base_url_valid's (release-lib.sh). The settings are one row (authentik reads them by pk=True).
WITH s AS (
  SELECT COALESCE(base_url, '') AS raw,
         rtrim(regexp_replace(COALESCE(base_url, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '/') AS v
  FROM authentik_admin_systemsettings LIMIT 1
)
SELECT concat_ws(':',
  COALESCE((SELECT CASE WHEN raw = '' THEN 'empty' WHEN v ~* '^https?://[^/[:space:]]+' THEN 'valid' ELSE 'invalid' END FROM s), 'empty'),
  COALESCE((SELECT CASE WHEN raw = '' THEN '' ELSE md5(v) END FROM s), ''));
