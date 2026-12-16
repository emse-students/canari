## P3 - Held migrations: baselines, dead objects, notepad columns, tier keys and the unread role column

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P3 - delete the migration files each baseline replaces, once production and dev are proven past them


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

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

**Not in this entry:** dropping dead objects ([own entry](held-migrations-and-dead-schema.md#p3---drop-the-objects-the-final-schema-carries-that-no-code-reads-or-writes)).

**Code owed in the same pull request:** the runner's "unused" state (tables exist, no replaced file
recorded, no baseline row: it runs the replaced files from disk, and is already refused in production by
`BASELINE_UNUSED_IN_PRODUCTION`) has nothing to run once they are deleted, so it must become a typed
refusal everywhere, with its test and a mutation proof like the other states.

### P3 - drop the objects the final schema carries that no code reads or writes


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

Found by `bun tools/migration-baseline/churn.mjs` while building the
[baseline](../infrastructure/migration-baseline.md#what-the-final-schema-carries-that-nothing-reads): tables and
columns added by migrations whose name appears in no service source (entities, raw SQL, services; specs
excluded), then grepped by hand. **None is dropped in the baseline change**; removal is ONE reviewed
migration, held for the owner like any drop, written after the evidence below is re-run.

| Object | Evidence | Verdict |
| --- | --- | --- |
| table `association_categories`, column `associations."categoryId"` | named only by migrations `021` (creates) and `147` (comment: left in place on purpose, so a rolled-back server still boots) and by specs (`poster.integration.spec.ts`, `account-erasure.coverage.spec.ts`); no entity, no service | dead; already its own entry: [drop the global association categories](held-migrations-and-dead-schema.md#p3---drop-association_categories-and-associationscategoryid-left-in-the-schema-by-migration-147) - do it in THAT migration, not twice |
| table `association_logo_url_rewrites` (`oldLogoUrl`, `newLogoUrl`, `associationUpdatedAt`, `rewrittenAt`) | written once by migration `106` as an audit copy of a logo rewrite; read by `account-erasure.coverage.spec.ts` only; no service reads or writes it. The erasure coverage test lists it, so the migration must update that spec | dead after the 106 repair is old enough to need no audit |
| column `lydia_enrolled_businesses."enrolledAt"` | filled by `DEFAULT now()` in migration `168`; `lydia-contract-flux.ts` joins and inserts into the table but never names the column | write-only; probably an intentional audit stamp, so the verdict is the owner's; drop only if nothing is to be audited |

Method and limits: a name found nowhere is a candidate, not a proof (a name built at runtime is
invisible; a column read by `SELECT *` is named nowhere). Indexes were NOT scanned: the planner reads
them, and a text search cannot call one unused - `pg_stat_user_indexes.idx_scan = 0` on production over a
full release cycle would, and that is a read-only query for the lead. The same scan covers columns the
ENTITIES define only as far as the entities themselves name them; an entity column no code touches is not
reported here.

**Owed:** the migration (each object in its own statement, `-- canari:hold-for-owner`), the spec edit, and
the baseline regenerated afterwards (`bun tools/migration-baseline/cli.mjs generate`).

### P3 - drop `association_categories` and `associations.categoryId`, left in the schema by migration 147


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Migration 147 (2026-11-08) replaced the global category by each map's own zones and switches
([carte](../carte-vie-asso.md#1-zones-per-map---the-global-category-is-gone)); the code stopped
reading and writing the table and the column, but the schema keeps them so a server rolled back to
the previous release still boots, and a build older than 147 still gets `[]` from the GET shim
([legacy-compatibility](../legacy-compatibility.md)).

**Owed:** one held migration dropping the FK, the column and the table, once the oldest release
production may roll back to no longer maps them (the precedent is migration 134), together with the
GET shim's removal, and `association_categories` taken out of `RAW_TABLES` in
`account-erasure.coverage.spec.ts` (listed there only because the table outlives its entity). The
dev seed already writes neither.

### P3 - drop the three notepad columns of `users` once every notepad has moved


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The notepad moved into "Mes notes" in `1.8.2` ([chat](../frontend/modules/chat.md#mes-notes---the-conversation-with-oneself-2026-11-22)):
each account's `users.notes`, `notesCiphertext` and `notesKey` are emptied by its own move
(`UsersService.moveNotes`), and the routes answer `410 NOTEPAD_MOVED` to an account holding none. The
columns themselves stay, because dropping them is destructive and an account that has not signed in
on `1.8.2` or later still holds its notepad there - dropping now would lose it (charter principle 2).

**What lifts it:** a count on production showing no row holding a notepad
(`SELECT count(*) FROM users WHERE COALESCE(NULLIF("notesCiphertext", ''), NULLIF(notes, '')) IS NOT NULL`)
- or the owner's decision about the accounts that never come back. Then a HELD core-service migration
drops the three columns (approval line per [cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)),
the notepad routes and `users/notepad.ts` go with it, and the
[legacy-compatibility](../legacy-compatibility.md) entry is closed. Also drop `notesKey` rows of
accounts that hold a key and no notepad (minted by an older build, never written to).

### P3 - Post-stable proposal for the user: a partial unique index on tier keys (2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

A tier key derived from its label is kept unique by an association-level advisory lock around the
sibling read and the insert ([cotisations](../cotisations.md#a-new-tiers-key-is-derived-from-its-label-server-2026-10-26)).
Nothing in the schema enforces it: an explicit key from an older client still goes through a
read-then-insert check without that lock. Proposed for after the 1.5.0 stable, needing the user's
yes because it is a migration: a partial unique index on `(associationId, variantKey)` for
`membership` products (plus one for the base tier's null key), after counting the duplicates it
would refuse.

**The read-only count is written (batch 14, 2026-11-12):** `tools/read-only-sql/membership-tier-key-duplicates.sql` lists every (association, tier key) held by more than one membership product, base tier included, and the total the index would refuse. Not run here: the lead runs it on dev, then on production with the owner. The migration is drafted only once the count is known (0: as proposed; otherwise the duplicates are settled first).

### P3 - `dm_group_members.role` promises group admins that do not exist (a held migration)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-15** ([moderation-authority](../moderation-authority.md), decision 10): in an
encrypted group ALL MEMBERS ARE EQUAL - *"A quoi sert un role d'admin dans les groupes ? Les
communautes oui, les groupes, tout le monde est a egalite non ?"*. Removing a member stays open to
every member.

**Done (2026-12-13).** `utils/group-membership.ts` no longer writes `role`
and the entity maps it INERT (`select`, `insert` and `update` all false, the database default fills it):
fully unmapped, `tools/migration-baseline/baseline.test.mjs` diverges from the frozen baseline, which
still holds the column. `assertCallerMayMutateMembership` never read it. The code is in `prod` only
after the next release, so the column is still there. The DROP migration drops the entity property
and regenerates the baseline in the same pull request.

**Left: the held DROP, ONE RELEASE AFTER the one that unmapped the column** (a migration applies
BEFORE the rolling replacement, and a still-running old image names `role` in its INSERTs). Next
chat-delivery migration: `ALTER TABLE dm_group_members DROP COLUMN IF EXISTS role;` then
`DROP TYPE IF EXISTS dm_group_members_role_enum;`, with `-- canari:hold-for-owner`, `SET lock_timeout`,
and its approval line merged by the owner or by the lead (2026-11-03 delegation,
[cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)). Before writing it,
enumerate every reader of the table outside the entity (raw SQL, other services, scripts).

**Proof.** The migration's pass on dev, `migrations.lock-timeout.spec.ts`, and the grid spec todo
(`members.controller.grid.spec.ts`) turned into nothing once the column is gone.
