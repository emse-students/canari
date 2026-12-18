-- Migration 232: the personal timetable ("Calendrier", owner decisions of 2026-12-18,
-- docs/wiki/decisions/2026-12-18/calendrier-ics.md).
--
-- Two small tables, one row of switches per user and one row per ICS link a user pasted. A timetable
-- link is a BEARER SECRET (the school portal's link carries the student's token), so it is stored
-- ENCRYPTED only: `"sealedUrl"` is `common/secret-box.ts`'s `v1.` envelope (AES-256-GCM, bound to the
-- row's user and id), never the link itself. No course is stored anywhere: the server reads the link
-- when the section is opened and keeps nothing of what it read.
--
-- - `timetable_settings`: one row per user who ever switched the section on or off. `enabled` is the
--   switch the navigation entry follows (like the Mail tab, but kept on the account, so it follows the
--   person across devices). Absent row = off.
-- - `timetable_links`: `name` and `color` as the user chose them, `hidden` the "Mes liens" toggle,
--   `position` the order they were added in.
--
-- `"userId"` is an account id (varchar(255), never uuid, `user-id-column.spec.ts`); no foreign key:
-- `users` is core-service's table. The account erasure deletes both tables' rows (`account-erasure.ts`).
--
-- The primary keys carry the names TypeORM gives them (`PK_` + a hash of table and column) and the id
-- default is the one `@PrimaryGeneratedColumn('uuid')` takes, so a database built from this file and one
-- built by the entities are the same (`tools/migration-baseline` compares them).
--
-- ADDITIVE: two new tables and one index, no existing row read or changed. ROLLBACK: an older image
-- never reads these tables. Idempotent for CD: IF NOT EXISTS.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS timetable_settings (
  "userId" varchar(255) NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "PK_f9a3582a7cc1e085b17e62fb70f" PRIMARY KEY ("userId")
);

CREATE TABLE IF NOT EXISTS timetable_links (
  id uuid NOT NULL DEFAULT uuid_generate_v4(),
  "userId" varchar(255) NOT NULL,
  name varchar(60) NOT NULL,
  color varchar(9) NOT NULL,
  "sealedUrl" text NOT NULL,
  hidden boolean NOT NULL DEFAULT false,
  "position" integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "PK_c25cd19bd6c3a12b3e58e9de181" PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS "IDX_timetable_links_user" ON timetable_links ("userId", "position");

COMMIT;
