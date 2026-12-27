-- Migration 252: A MANAGER'S REVIEW OF AN ANSWER (G-REVIEW, docs/wiki/forms-capability-audit-2026-11-06.md section 5;
-- docs/wiki/frontend/modules/forms.md "Reviewing an answer"). (251 is held by another change: a gap is harmless.)
--
-- `submissions."reviewStatus"`: NULL (not reviewed) or 'shortlisted' / 'accepted' / 'rejected'. `submissions."reviewNote"`:
--   a private memo of at most 1000 characters. `submissions."reviewedBy"` / `"reviewedAt"`: who changed the review last and
--   when - the audit line a note about a person owes (docs/wiki/compliance/register-of-processing.md).
--
-- READ AND WRITTEN ONLY BY THE FORM'S MANAGERS: no view a submitter or a guest gets carries these columns
--   (`submission.projection.ts` is an allowlist). Never set on an anonymous form (refused 409 by the service). The columns
--   go with the row: deleting an answer deletes its review, and the erasure of the person who answered NULLs the review
--   (`account-erasure.ts`: the row stays as a seat, the opinion about the person does not).
--
-- ADDITIVE: four nullable columns, no default, no existing row read or changed; the CHECKs hold on NULL. Idempotent for CD.
--
-- ROLLBACK. An older image never reads them:
--   ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_review_chk;
--   ALTER TABLE submissions DROP COLUMN IF EXISTS "reviewedAt", DROP COLUMN IF EXISTS "reviewedBy",
--     DROP COLUMN IF EXISTS "reviewNote", DROP COLUMN IF EXISTS "reviewStatus";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "reviewStatus" varchar(16);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "reviewNote" text;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "reviewedBy" varchar(255);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "reviewedAt" timestamptz;

ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_review_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_review_chk CHECK (
  ("reviewStatus" IS NULL OR "reviewStatus" IN ('shortlisted', 'accepted', 'rejected'))
  AND ("reviewNote" IS NULL OR char_length("reviewNote") BETWEEN 1 AND 1000)
);

COMMIT;
