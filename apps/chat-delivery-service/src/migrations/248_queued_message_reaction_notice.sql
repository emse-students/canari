-- Migration 248: whether a queued row is a REACTION NOTICE (the sender named its recipient as the
-- account a reaction frame rings, 2026-12-30 "the server sees less").
--
-- The server no longer reads a reaction's emoji: the author's device decrypts the frame and composes
-- the notification. The frame travels as an ordinary silent MLS frame, so the server cannot tell a
-- later wake fetch (`GET /mls/push/wake`) that this row is a reaction - this column, written at
-- enqueue from the sender's clear `notifyUserId` hint, is that fact. It selects the Reactions
-- switch instead of Messages and lets a device that cannot decrypt draw the plain sentence.
--
-- Additive, no data rewrite: every existing row reads false, which is what it was.
-- Idempotent: ADD COLUMN IF NOT EXISTS. Design: docs/wiki/protocols/content-free-push-2026-12.md.
--
-- LOCK TIMEOUT: ADD COLUMN takes ACCESS EXCLUSIVE on `queued_message`, the table every send writes
-- and every pull reads. Waiting behind a long transaction would stall all of them behind the queued
-- lock request, so the migration gives up instead; the deploy then fails loudly and a re-run is safe
-- (idempotent above). Asserted by `migrations.lock-timeout.spec.ts`.
SET lock_timeout = '5s';

ALTER TABLE queued_message
    ADD COLUMN IF NOT EXISTS "reactionNotice" BOOLEAN NOT NULL DEFAULT false;
