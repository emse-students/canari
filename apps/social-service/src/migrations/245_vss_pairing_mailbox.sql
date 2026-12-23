-- Migration 245: the PAIRING MAILBOX of the VSS referents' PC (docs/wiki/protocols/vss-referent-pc.md, "What
-- happens under the QR" and "What the server learns"; slice 3 of vss-referent-pc-slices.md; charter principle 1).
--
-- `vss_pairing_messages`: the few opaque messages a referent's phone leaves for the referent's own PC while a PC is
-- being added (the anchor of the chain: nonce + AES-256-GCM ciphertext, which only the holder of `s` can open).
--   address   - 32 bytes the two sides derive from `s`; the server never learns `s`. Not a dispositif, a
--               dossier or a device: nothing here joins to the reporting scheme.
--   seq       - the message's rank inside one address (at most 4, `vss-pairing.ts`).
--   userId    - the account that may post and read this address, so a second account never meets the row.
--               SHORT-LIVED: it goes with the row, on the PC's acknowledgement or at expiry, and is also erased
--               with the account (`vss_pairing_messages.userId` is classified `delete` in account-erasure.ts).
--   body      - the opaque message, 1..256 bytes (the real one is 64).
--   expiresAt - THE DURABLE STATE THAT ENDS A ROW: a read refuses a row past it, whether or not any sweep has run.
--               The sweep (a daily cron and every post to the same address) only reclaims room.
-- No date finer than the expiry, no ip, no user agent, no key.
--
-- ADDITIVE and plain (not held): one new table and two indexes, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS vss_pairing_messages;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS vss_pairing_messages (
  "address" bytea NOT NULL CHECK (octet_length("address") = 32),
  "seq" smallint NOT NULL CHECK ("seq" >= 0 AND "seq" < 4),
  "userId" varchar(255) NOT NULL,
  "body" bytea NOT NULL CHECK (octet_length("body") BETWEEN 1 AND 256),
  "expiresAt" timestamptz NOT NULL,
  PRIMARY KEY ("address", "seq")
);

CREATE INDEX IF NOT EXISTS vss_pairing_messages_user_idx ON vss_pairing_messages ("userId");

CREATE INDEX IF NOT EXISTS vss_pairing_messages_expires_idx ON vss_pairing_messages ("expiresAt");

COMMIT;
