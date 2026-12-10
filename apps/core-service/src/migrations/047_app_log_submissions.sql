-- Migration 047: the in-app logs a member chose to send to the team.
--
-- "Envoyer mon journal a l'equipe" (Settings > About): the member presses the button, confirms what
-- leaves, and the log the export button would have saved is stored here instead of being mailed by
-- hand. Only platform admins read it (`users/admin/app-logs`), and every row is deleted 30 days after
-- it was received (`AppLogRetentionService`). The text is the redacted in-app log, never message
-- contents (docs/wiki/app-log-submission.md).
--
-- No foreign key: `user_id` is the OIDC subject (a varchar) and an account erasure deletes the rows
-- in code (`CORE_ERASURE_STATEMENTS`), like `help_seen`.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

CREATE TABLE IF NOT EXISTS app_log_submissions (
    id          UUID NOT NULL DEFAULT gen_random_uuid(),
    user_id     VARCHAR(255) NOT NULL,
    app_version VARCHAR(64) NOT NULL,
    platform    VARCHAR(32) NOT NULL,
    size_bytes  INTEGER NOT NULL,
    body        TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The name TypeORM derives for this table, so a database built by `synchronize` and one built by
    -- this file hold the same constraint (tools/migration-baseline).
    CONSTRAINT "PK_fe6d762a9aec409e27a23c1da34" PRIMARY KEY (id)
);

-- The daily count per account, and the admin list newest first (the index is ascending: the entity
-- decorator cannot say DESC, and a backward scan serves the same order).
CREATE INDEX IF NOT EXISTS "IDX_app_log_submissions_user_received" ON app_log_submissions (user_id, received_at);
-- The retention sweep deletes by age.
CREATE INDEX IF NOT EXISTS "IDX_app_log_submissions_received" ON app_log_submissions (received_at);
