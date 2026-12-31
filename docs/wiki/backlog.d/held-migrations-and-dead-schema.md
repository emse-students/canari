## P3 - Held migrations: baselines, notepad columns, tier keys, the last dead column and the push-mute drop (stage two)

target: 1.12.6

### P3 - delete the migration files each baseline replaces, once production and dev are proven past them

The baselines ([migration-baseline](../infrastructure/migration-baseline.md), decision
[2026-12-09](../decisions/2026-12-09/migrations-are-consolidated-into-a-baseline.md)) ship WITH the old
files, so this release changes nothing for a database that has them. This entry is the follow-up that
makes the consolidation real: delete `apps/*/src/migrations/*.sql` named by a `canari:replaces` line
(about 305 files), in one reviewed pull request. It is gated on facts, never on a date.

**Run Proof 1 (below, read-only) on production AND dev BEFORE cutting the stable that ships the baselines**,
not after: it is the check that every replaced file is in each ledger, which is what makes "past" true. A
non-empty result means that estate is "partial" or "unused" and the first deploy would refuse or replay.

**Safest order**

1. The release carrying the baselines is installed on dev, then production. Each baseline is only
   RECORDED (state "past"); the logs say so.
2. One release cycle passes with no rollback to a build older than the baselines.
3. The lead runs the READ-ONLY proofs below on production AND dev, and pastes the outputs here.
4. Then, and only then, the deletion pull request: the files go, the `canari:replaces` lines stay (they
   are what the "past" check reads, from the ledger, never from disk), and `canari:cut` may move.

**What the deletion pull request owes, given the baseline is frozen at its cut tag**

- The generator, the equivalence test and `check` read the replaced files AND the entities from the cut TAG
  through git (`filesAtTag`), so deleting them from the tree changes nothing for the tools. The tag must stay
  fetchable: CI fetches it by name from the `canari:cut` header (`test-ci-scripts`, "Migration baselines equal
  the chain"); a tag that is deleted or rewritten breaks the frozen test, so tags are never moved.
- `newerFiles` (the files no baseline replaces) is what stays on disk and is replayed on top; after the
  deletion it is simply every remaining file.
- The runner's baseline-recorded "past" decision and the "fresh" path need no change; the "unused" state
  (below) does.
- A moved `canari:cut` is a regeneration from the new tag (`bun cli.mjs generate --cut-tag <tag>`), reviewed
  as one diff, and its replaced list is `filesAtTag` of the new tag.

**Proof 1 - every replaced file is in the ledger** (read-only; run on production and on dev, against the
database the runner migrates). `replaced.txt` is the list from the headers:
`grep -h 'canari:replaces' apps/*/src/baseline/baseline.sql | sed 's/.*replaces //'`.

```sql
-- must return 0 rows: a replaced file the ledger does not list
SELECT f FROM unnest(string_to_array(:'replaced', E'\n')) AS f
WHERE f <> '' AND NOT EXISTS (SELECT 1 FROM schema_migrations m WHERE m.filename = f);
-- and the baselines themselves are recorded (4 rows once the release ran)
SELECT filename, applied_at FROM schema_migrations WHERE filename LIKE '%/baseline/baseline.sql' ORDER BY 1;
```

**Proof 2 - the live schema is the baseline's schema** (this is what the change itself could not prove,
having no production access): a schema-only dump of production and of dev through the tool's normaliser,
compared with the baselines + newer files built on a throwaway database.

```sh
pg_dump --schema-only --no-owner --no-privileges <prod connection> > prod.sql   # read-only
bun tools/migration-baseline/cli.mjs normalise prod.sql > prod.norm
# and the same for dev; compare each with the normalised dump of `bun cli.mjs check`'s fresh database
```

Any block that differs is either an object a migration forgot (fix it in a NEW migration first) or drift
on the box (name it). The deletion does not proceed over a difference.

**Not in this entry:** dropping dead objects (built, below).

**Code owed in the same pull request:** the runner's "unused" state (tables exist, no replaced file
recorded, no baseline row: it runs the replaced files from disk, and is already refused in production by
`BASELINE_UNUSED_IN_PRODUCTION`) has nothing to run once they are deleted, so it must become a typed
refusal everywhere, with its test and a mutation proof like the other states.

### Built 2026-12-29 - two held migrations, awaiting their approval lines

The group-member entity no longer maps
`dm_group_members.role` (asserted by `members.controller.grid.spec.ts`); its drop waits for the next section. `migration-drop-column.test.mjs`
accepts an INERT mapping as unmapped only when `select`, `insert` and `update` are all false AND no `default`,
`generated`, `asExpression` or date/version decorator is present (those still land in `INSERT ... RETURNING`). Chat-delivery `247` drops the redundant
`queued_message ("recipientId", "deviceId")` index (a prefix of `IDX_queued_message_pull_keyset`, guarded: it refuses when
the keyset index is missing or invalid); social `264` drops `associations."categoryId"`, `association_categories` and
`association_logo_url_rewrites` (the categories route went on 2026-12-23, `prod-released` maps neither). Each header
carries its COUNT BEFORE, its rollback floor and rollback note; each has an integration spec run by the CI job of its service.
The baselines needed no regeneration: they equal the chain with the new files on top (`baseline.test.mjs`).

### P3 - drop `dm_group_members.role` and `dm_group_members_role_enum`: a held chat-delivery migration, the release AFTER the one that ships the unmapping

Unmapped in `1.12.5` (the entity names no `role`). v1.12.4 mapped it with `select/insert/update: false` but ALSO `default: 'member'`,
and TypeORM returns every defaulted column from an insert (`INSERT ... RETURNING "id","awaitingAdmission","role"`), so a drop in
the same release breaks every group-member insert of the old image during the rolling switch and of any rollback to `v1.12.4`.
**Rollback floor = the first release without the mapping** (`1.12.5`): the drop is built once `prod-released` is a stable carrying
the unmapping. Nothing reads the column (every row holds `member`; owner, 2026-11-15: all members of an encrypted group are equal).

**Buildable once `prod-released` carries `1.12.5` (stable of 2027-01-01).** **Left:** a chat-delivery migration `NNN_drop_dm_group_members_role.sql`: `-- canari:hold-for-owner`, `SET lock_timeout = '5s'`,
`ALTER TABLE dm_group_members DROP COLUMN IF EXISTS role` then `DROP TYPE IF EXISTS dm_group_members_role_enum` (no CASCADE), a header
with the COUNT BEFORE (`SELECT role, count(*) FROM dm_group_members GROUP BY role`), the rollback floor and note
(`CREATE TYPE ... AS ENUM ('admin','member')`, `ADD COLUMN IF NOT EXISTS role ... NOT NULL DEFAULT 'member'`), an integration spec, an entry in
`migrations.lock-timeout.spec.ts`, `bun infrastructure/local/migration-class.mjs --write`, the `p2-deploy-refuses-a-tag-older-than-the-rollback-floor`
list, and this section deleted. `target: 1.12.6` (the same stable cycle as the push-mute drop).

### P3 - drop `lydia_enrolled_businesses."enrolledAt"`, the one dead object left (the owner's verdict)

Found by `bun tools/migration-baseline/churn.mjs`: filled by `DEFAULT now()` in migration `168`, never named by
`lydia-contract-flux.ts`. Write-only, and probably an intentional audit stamp, so **the verdict is the owner's, parked in [open-questions](../open-questions.md)**: drop it
only if nothing is to be audited (a one-line column drop in a held social migration once decided). Indexes were NOT scanned
by the churn tool: `pg_stat_user_indexes.idx_scan = 0` on production over a full release cycle would name an unused one
(a read-only query for the lead).

### P3 - drop the three notepad columns of `users` once every notepad has moved

The notepad moved into "Mes notes" in `1.8.2` ([chat](../frontend/modules/chat-new-conversations.md)):
each account's `users.notes`, `notesCiphertext` and `notesKey` are emptied by its own move
(`UsersService.moveNotes`), and the routes answer `410 NOTEPAD_MOVED` to an account holding none. The
columns themselves stay, because dropping them is destructive and an account that has not signed in
on `1.8.2` or later still holds its notepad there - dropping now would lose it (charter principle 2).

**Count read 2026-12-31: production holds exactly 1 row still carrying a notepad**, so the first lift is not met; the rule for accounts that never come back is the owner's, parked in [open-questions](../open-questions.md). **What lifts it:** a count on production showing no row holding a notepad
(`SELECT count(*) FROM users WHERE COALESCE(NULLIF("notesCiphertext", ''), NULLIF(notes, '')) IS NOT NULL`)
- or the owner's decision about the accounts that never come back. Then a HELD core-service migration
drops the three columns (approval line per [cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)),
the notepad routes and `users/notepad.ts` go with it, and the
[legacy-compatibility](../legacy-compatibility.md) entry is closed. Also drop `notesKey` rows of
accounts that hold a key and no notepad (minted by an older build, never written to).

### Built 2026-12-31 - a partial unique index on tier keys (held migration 271, awaiting its approval line)

The read-only count ran on 2026-12-31 on dev AND production: 0 duplicated keys on both (both queries of
`tools/read-only-sql/membership-tier-key-duplicates.sql`). Social `271` builds the two partial unique
indexes (named tier, and the base tier's NULL key), with an integration spec (a duplicate is refused, the
advisory-lock path still works, a replay is a no-op) and `ProductsService.guardTierKeyRace`, which answers
the driver's refusal as the existing typed `TIER_VARIANT_EXISTS` / `TIER_BASE_EXISTS`
([cotisations](../cotisations-tiers.md)). It is deleted from this entry when its approval line merges.

### P3 - drop `association_push_mutes` and `canari_push_mute_to_bell()`: stage two, in the release AFTER the stage-one stable

**Stage one is BUILT (2026-12-29):** no code names the table (`AccountBellsService.setLevel`, a new follow's reset, the
account erasure and the export no longer do; the coverage spec classifies the column `kept`). An image that still names it
would fail every bell write once the table is gone, which is why the drop is NOT in the same release
([legacy-compatibility](../legacy-compatibility.md)). Rows of an account erased between stage one and the drop stay until the
drop destroys the table (an association id and an account id, no content).

**Buildable once `prod-released` carries `1.12.5` (stable of 2027-01-01).** **Left:** a social migration `NNN_drop_association_push_mutes.sql`, built once `prod-released` is a stable carrying stage
one: `-- canari:hold-for-owner`, `SET lock_timeout`, `DROP TRIGGER`/`DROP FUNCTION IF EXISTS canari_push_mute_to_bell()`
BEFORE `DROP TABLE IF EXISTS association_push_mutes` (dropping the table removes the trigger, not its function), the
`association_push_mutes` entries of `RAW_TABLES` and the `kept` disposition removed from the erasure coverage spec, the
integration spec, `bun infrastructure/local/migration-class.mjs --write`, and this entry deleted.
