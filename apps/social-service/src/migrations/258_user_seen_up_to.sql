-- Migration 258: "SEEN UP TO", one server-side date per account (owner, 2026-11-10, decision B of the
-- 1.6.9 feed tabs; docs/wiki/engagement.md and docs/wiki/frontend/modules/posts.md).
--
-- The feed's "Nouveau" badge was drawn from one per-device instant (localStorage), so two devices of one
-- account disagreed and a reinstall forgot it. This table holds ONE instant per account: the
-- publication date of the newest post the reader's feed has shown them. NEVER a per-post history.
-- Pour toi's first band reads it: a followed post placed after it comes first.
--
-- ONE ROW PER PERSON WHO OPENED THE FEED; no row means "never recorded" (the band then falls back to its
-- 48 h lead, `for-you-feed.ts`). The write is monotone (`GREATEST`, in `seen-up-to.controller.ts`), so two
-- devices cannot move the date back. Erasure: the person's row (account-erasure.ts). GDPR register C5.
--
-- ADDITIVE: one new table, no existing row read or changed. Idempotent for CD: IF NOT EXISTS.
--
-- ROLLBACK: DROP TABLE IF EXISTS user_seen_up_to; an older image never reads it.
--
-- LOCKS. CREATE TABLE takes no lock on an existing relation; the migration gives up after 5 s all the same.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS user_seen_up_to (
  "userId"    varchar(255) PRIMARY KEY,
  "seenUpTo"  timestamptz  NOT NULL,
  "updatedAt" timestamptz  NOT NULL DEFAULT now()
);

COMMIT;
