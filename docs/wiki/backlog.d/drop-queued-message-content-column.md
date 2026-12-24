## P3 - drop the retired `queued_message.content` column

target: 1.12.4

The column is unmapped from `QueuedMessage` (2026-12-24, [legacy-compatibility](../legacy-compatibility.md)) and held 0 rows of 75070 on production. Left: ONE held migration, `ALTER TABLE queued_message DROP COLUMN IF EXISTS "content"` (chat-delivery, next free number, classified with `bun infrastructure/local/migration-class.mjs --write`; a `DROP`, so its approval line is the owner's or the lead's under the 2026-11-03 delegation).

**It ships only when** `git merge-base --is-ancestor <the unmapping's squash commit> prod-released` holds AND dev serves the unmapped image: migrations apply BEFORE the rolling replacement, and the previous image still names `"content"` in every queue INSERT and SELECT ([durable-rules](../durable-rules-release-deploy.md), precedent `posts.pinned`). `.github/scripts/tests/migration-drop-column.test.mjs` fails a drop of a column `prod-released` still maps.

**Rollback floor, for good once it ships:** no image older than the unmapping may serve after the drop (the oldest image a rollback may reach is the stable carrying the unmapping).

Delete this entry in the pull request that adds the migration.
