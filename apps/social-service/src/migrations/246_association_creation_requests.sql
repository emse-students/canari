-- Migration 246: the ASSOCIATION CREATION REQUESTS (owner, 2026-12-24: "Tout etudiant demande, le BDE valide";
-- docs/wiki/association-creation-requests.md).
--
-- One table. A signed-in student asks for an association or a list (never an institution) that will depend on a
-- BDE; that BDE's MANAGE_ASSO holders (or a platform admin) accept it - the entity is then created through the one
-- creation function, `AssociationsService.create` - or refuse it with an optional reason.
--
--   requesterId       - the asking account. Personal data: the account erasure deletes the requester's rows.
--   bdeId             - the BDE the entity will depend on (its parent). ON DELETE CASCADE: a BDE deleted takes
--                       the requests addressed to it along.
--   status            - pending | accepted | refused | withdrawn. THE DURABLE STATE every limit reads: a requester
--                       holds at most 3 PENDING rows (`ASSOCIATION_REQUEST_PENDING_LIMIT`), counted, never timed.
--   decidedBy         - who accepted, refused or withdrew; anonymised by the erasure when it is the erased account.
--   createdAssociationId - the entity an accepted request made; SET NULL when that entity is deleted.
--
-- One unique index: the same requester cannot hold two PENDING requests of one name to one BDE (a double click).
--
-- ADDITIVE and plain (not held): one new table and three indexes, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS association_creation_requests;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS association_creation_requests (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "requesterId" varchar(255) NOT NULL,
  "name" varchar(100) NOT NULL,
  "description" varchar(2000),
  "type" varchar(16) NOT NULL CHECK ("type" IN ('association', 'list')),
  "logoUrl" text,
  "bdeId" uuid NOT NULL REFERENCES associations ("id") ON DELETE CASCADE,
  "status" varchar(16) NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending', 'accepted', 'refused', 'withdrawn')),
  "decidedBy" varchar(255),
  "decidedAt" timestamptz,
  "refusalReason" varchar(500),
  "createdAssociationId" uuid REFERENCES associations ("id") ON DELETE SET NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS association_creation_requests_pending_uniq
  ON association_creation_requests ("requesterId", lower("name"), "bdeId") WHERE "status" = 'pending';

CREATE INDEX IF NOT EXISTS association_creation_requests_bde_pending_idx
  ON association_creation_requests ("bdeId") WHERE "status" = 'pending';

CREATE INDEX IF NOT EXISTS association_creation_requests_requester_idx
  ON association_creation_requests ("requesterId", "createdAt" DESC);

COMMIT;
