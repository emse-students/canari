-- Migration 063: dm_groups.name is NULL for every group (sealed names, slice D, 2026-12-07).
-- canari:hold-for-owner: it overwrites data it cannot give back - the plaintext group names that builds up to 1.8.5 wrote
--
-- A group's name is state the members carry in MLS; since slice C the server writes none, refuses one,
-- and serves the EMPTY STRING for a group (`servedConversationName`), so what this column still holds
-- for a group is read by nobody and is a plaintext name at rest (principle 1 of docs/principes.md).
-- This migration nulls it. Mechanism and slicing: docs/wiki/protocols/sealed-names.md ("Slice D").
--
-- TIMING - IT SHIPS ONE STABLE AFTER SLICE C, NEVER WITH IT. A release before slice C (1.8.7) serves the
-- stored name as is, and its clients label a Welcome `name ?? senderId`: a NULL served by that code
-- (during the deploy window, while the old container still serves, or after a rollback to it) makes
-- a device overwrite a dated name with a sender id. So this file is merged only once the stable
-- carrying slice C is out, and the rollback target is then a build that serves '' for a group.
--
-- ALLOWLIST, NOT DENYLIST. A row is touched only when ALL of these hold:
--   "isGroup" = true                 (a DM keeps its canonical `self::peer` key in this column: the
--                                     1:1 lookup reads it; a self conversation is isGroup = false)
--   name IS NOT NULL                 (nothing to do otherwise, and an idempotent re-run touches nothing)
--   name !~ '^[^:]+::[^:]+$'         (a legacy 1:1 flagged as a group still carries its canonical key,
--                                     `a::b`; nulling it would destroy what a DM needs. Such a row is
--                                     COUNTED and left alone. A chosen name that merely contains '::'
--                                     is not that shape and is nulled; one that is exactly x::y is
--                                     spared, the safe side. Purely conservative: since slice C an
--                                     isGroup = true row is served '' whatever it holds, so no
--                                     reader depends on a group row keeping its key.)
-- NULL, not '': the column is nullable and a group created since slice C is written with none, so NULL
-- is the value a fresh group has; every reader answers '' for a group whatever the column holds.
--
-- NO DELETE, NO SCHEMA CHANGE. The column stays, so a revert of the code needs no schema change (but see TIMING). THE NAMES
-- DO NOT COME BACK from this file: down is nothing; only the pre-migration dump (the deploy takes one
-- right before a held file) restores them, which is why this file is HELD.
-- Idempotent: the second run finds no row to touch and reports zero.
--
-- It logs, as NOTICE lines psql prints into the deploy log: the group rows holding a name before, the
-- key-shaped rows it leaves, the rows named like ' & ' (a legacy label of two people), the rows it
-- nulled, and the group rows still holding a name after (expected: the left-alone count).
-- Row locks only; one UPDATE over a table of a few thousand rows.
SET lock_timeout = '5s';

DO $$
DECLARE
  named_before   bigint;
  key_shaped     bigint;
  amp_named      bigint;
  nulled         bigint;
  named_after    bigint;
BEGIN
  IF to_regclass('dm_groups') IS NULL THEN
    RAISE NOTICE '[063] dm_groups does not exist: nothing to do';
    RETURN;
  END IF;

  SELECT count(*) INTO named_before FROM dm_groups WHERE "isGroup" = true AND name IS NOT NULL;
  SELECT count(*) INTO key_shaped
    FROM dm_groups WHERE "isGroup" = true AND name IS NOT NULL AND name ~ '^[^:]+::[^:]+$';
  SELECT count(*) INTO amp_named
    FROM dm_groups WHERE "isGroup" = true AND name IS NOT NULL AND name LIKE '% & %';
  RAISE NOTICE '[063] before: % group row(s) hold a name, of which % look like a 1:1 key (left alone) and % are named like "A & B"',
    named_before, key_shaped, amp_named;

  UPDATE dm_groups SET name = NULL
    WHERE "isGroup" = true AND name IS NOT NULL AND name !~ '^[^:]+::[^:]+$';
  GET DIAGNOSTICS nulled = ROW_COUNT;

  SELECT count(*) INTO named_after FROM dm_groups WHERE "isGroup" = true AND name IS NOT NULL;
  RAISE NOTICE '[063] after: % group row(s) nulled, % group row(s) still hold a name (expected %)',
    nulled, named_after, key_shaped;

  IF named_after <> key_shaped THEN
    RAISE EXCEPTION '[063] % group row(s) still hold a name but only % look like a key: refusing',
      named_after, key_shaped;
  END IF;
END $$;
