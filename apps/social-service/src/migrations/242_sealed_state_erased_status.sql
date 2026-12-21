-- Migration 242: the `erased` status of a sealed community state record (sealed-names, slice E1b;
-- docs/wiki/protocols/sealed-names-slice-e1-protocol.md, section 11).
--
-- The daily sweep turns a record whose minter's account was erased 30 days ago into a TOMBSTONE:
-- status `erased`, the counter KEPT as the record's floor (a restart from 1 would make every device
-- that noted a higher counter refuse the next record, the deadlock the design rejected), and the
-- session, minter and ciphertext blanked. It is never served. This widens the status check by one
-- allowed value; no row changes.
--
-- Idempotent: the check is dropped IF EXISTS and added again, so a replay changes nothing.
--
-- ROLLBACK (only once no row is `erased`):
--   ALTER TABLE sealed_state_records DROP CONSTRAINT IF EXISTS "CK_sealed_state_status";
--   ALTER TABLE sealed_state_records ADD CONSTRAINT "CK_sealed_state_status"
--     CHECK ("status" IN ('current', 'pending'));

SET lock_timeout = '5s';

-- ONE TRANSACTION: a lock timeout on the ADD must not leave the table without its check.
BEGIN;

ALTER TABLE sealed_state_records DROP CONSTRAINT IF EXISTS "CK_sealed_state_status";
ALTER TABLE sealed_state_records ADD CONSTRAINT "CK_sealed_state_status"
  CHECK ("status" IN ('current', 'pending', 'erased'));

COMMIT;
