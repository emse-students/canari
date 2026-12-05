-- What authentik 2026.11 would find on a 2026.8 database to fill its base URL from, read-only
-- (deploy-stack.sh, base_url_probe; release-lib.sh, ak_base_url_verdict): one line,
-- `<setting>:<md5>:<outpost>:<md5>`, each state `empty`, `valid` or `invalid` after authentik's own
-- normalization (whitespace around, then trailing slashes, dropped), with the md5 of the normalized
-- value so no value leaves the database. The expression is ak_base_url_valid's. The tenant row is the
-- one of schema `public` (postgresql.default_schema, which MiConnect never sets).
WITH s AS (
  SELECT COALESCE(base_url, '') AS raw,
         rtrim(regexp_replace(COALESCE(base_url, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '/') AS v
  FROM authentik_tenants_tenant WHERE schema_name = 'public'
), o AS (
  SELECT rtrim(regexp_replace(COALESCE(_config->>'authentik_host', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '/') AS v
  FROM authentik_outposts_outpost WHERE managed = 'goauthentik.io/outposts/embedded' ORDER BY uuid LIMIT 1
)
SELECT concat_ws(':',
  COALESCE((SELECT CASE WHEN raw = '' THEN 'empty' WHEN v ~* '^https?://[^/[:space:]]+' THEN 'valid' ELSE 'invalid' END FROM s), 'empty'),
  COALESCE((SELECT CASE WHEN raw = '' THEN '' ELSE md5(v) END FROM s), ''),
  COALESCE((SELECT CASE WHEN v = '' THEN 'empty' WHEN v ~* '^https?://[^/[:space:]]+' THEN 'valid' ELSE 'invalid' END FROM o), 'empty'),
  COALESCE((SELECT CASE WHEN v = '' THEN '' ELSE md5(v) END FROM o), ''));
