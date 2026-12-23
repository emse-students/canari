-- Migration 245: the PAIRING MAILBOX of the VSS referents' PC (docs/wiki/protocols/vss-referent-pc.md, "What
-- happens under the QR" and "What the server learns"; slice 3 of vss-referent-pc-slices.md; charter principle 1).
--
-- Two tables, because the OWNER of an address is settled BEFORE any message: the PC, signed in, CLAIMS the address
-- (derived from the secret `s` it keeps) before it draws the QR, so an onlooker who sees the QR cannot take the
-- address first. After the claim only that account posts, reads or acknowledges.
--
-- `vss_pairing_owners`: one row per claimed address.
--   address   - 32 bytes the two sides derive from `s`; the server never learns `s`.
--   userId    - the claiming account. SHORT-LIVED: it goes with the row, on the PC's acknowledgement or at expiry,
--               and is also erased with the account (`vss_pairing_owners.userId` is classified `delete`).
--   expiresAt - THE DURABLE STATE THAT ENDS A PAIRING, truncated to the minute so the row does not carry the exact
--               time of the claim. A read refuses a pairing past it whether or not any sweep has run; the sweep (a
--               daily cron and every claim of the same address) only reclaims room.
-- `vss_pairing_messages`: the few opaque messages the phone leaves for the PC (the anchor of the chain: nonce +
--   AES-256-GCM ciphertext, which only the holder of `s` opens), 1..256 bytes (the real one is 64), at most 4 per
--   address. No account and no time of its own: it ends with its owner row (ON DELETE CASCADE).
-- It adds nothing the chain does not already tell: no dispositif, dossier, device, ip, user agent or key.
--
-- ADDITIVE and plain (not held): two new tables and one index, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the tables:
--   DROP TABLE IF EXISTS vss_pairing_messages;
--   DROP TABLE IF EXISTS vss_pairing_owners;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS vss_pairing_owners (
  "address" bytea PRIMARY KEY CHECK (octet_length("address") = 32),
  "userId" varchar(255) NOT NULL,
  "expiresAt" timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS vss_pairing_owners_user_idx ON vss_pairing_owners ("userId");

CREATE TABLE IF NOT EXISTS vss_pairing_messages (
  "address" bytea NOT NULL REFERENCES vss_pairing_owners ("address") ON DELETE CASCADE,
  "seq" smallint NOT NULL CHECK ("seq" >= 0 AND "seq" < 4),
  "body" bytea NOT NULL CHECK (octet_length("body") BETWEEN 1 AND 256),
  PRIMARY KEY ("address", "seq")
);

COMMIT;
