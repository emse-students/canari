-- Migration 223: a guest's file on a public form (docs/wiki/decisions/2026-12-17/
-- a-guests-file-on-a-public-form-the-abuse-design.md, docs/wiki/frontend/modules/forms.md).
--
-- A member's file is owned by its uploader (`form_files."uploaderId"`). A guest has no account, so a
-- guest's row names nobody: it carries
-- - `claimHash`: the SHA-256 of a 128-bit secret shown to the uploader once; the submit must quote the
--   secret for the row to be attached (a guest who learns another's file id attaches nothing);
-- - `guestVisitorKey`: the pseudonymous per-form visitor key (`guest-visitor.ts`), which only counts the
--   visitor's UNSENT files and is cleared the moment the file is attached.
-- Exactly one of the two identities is set (the CHECK below): a member's row has an uploader and neither
-- guest column, a guest's row has a claim hash and no uploader.
--
-- ADDITIVE and backward compatible: an older server never reads a NULL uploader (it cannot create one),
-- so the order is migrate first, deploy second. The CHECK is added NOT VALID then validated, so the scan
-- of existing rows holds a lock that lets reads and writes through.
--
-- ROLLBACK (only while no guest row exists, else delete those rows first):
--   ALTER TABLE form_files DROP CONSTRAINT IF EXISTS form_files_one_identity;
--   ALTER TABLE form_files ALTER COLUMN "uploaderId" SET NOT NULL;
--   ALTER TABLE form_files DROP COLUMN IF EXISTS "claimHash", DROP COLUMN IF EXISTS "guestVisitorKey";
--
-- Idempotent for CD.

SET lock_timeout = '5s';

ALTER TABLE form_files ALTER COLUMN "uploaderId" DROP NOT NULL;
ALTER TABLE form_files ADD COLUMN IF NOT EXISTS "claimHash" text NULL;
ALTER TABLE form_files ADD COLUMN IF NOT EXISTS "guestVisitorKey" text NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'form_files_one_identity'
                 AND conrelid = 'form_files'::regclass) THEN
    ALTER TABLE form_files
      ADD CONSTRAINT form_files_one_identity CHECK (
        ("uploaderId" IS NOT NULL AND "claimHash" IS NULL AND "guestVisitorKey" IS NULL)
        OR ("uploaderId" IS NULL AND "claimHash" IS NOT NULL)
      ) NOT VALID;
  END IF;
END
$$;

ALTER TABLE form_files VALIDATE CONSTRAINT form_files_one_identity;

-- The three counts of a guest upload read only a guest's unsent, unpurged rows.
CREATE INDEX IF NOT EXISTS form_files_guest_unsent_idx
  ON form_files ("formId", "guestVisitorKey")
  WHERE "claimHash" IS NOT NULL AND "submissionId" IS NULL AND "purgedAt" IS NULL;
