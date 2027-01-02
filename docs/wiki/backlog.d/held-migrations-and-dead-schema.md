## P3 - Database clean-up: delete the old migration files once proven, and the last dead columns

target: 1.12.6

### P3 - delete the migration files each baseline replaces, once production and dev are proven past them

The baselines ([migration-baseline](../infrastructure/migration-baseline.md), decision
[2026-12-09](../decisions/2026-12-09/migrations-are-consolidated-into-a-baseline.md)) ship WITH the old
files, so this release changes nothing for a database that has them. This entry is the follow-up that
makes the consolidation real: delete `apps/*/src/migrations/*.sql` named by a `canari:replaces` line
(about 305 files), in one reviewed pull request. It is gated on facts, never on a date.

**Proof 1 is DONE (read 2027-01-02 from the deploy logs, no query needed).** The runner records a baseline as
"past" only when the ledger lists EVERY file it replaces (a part of them is refused), and the first deploy
that carried the baselines said so for all 305 (62 chat-delivery, 44 core, 4 media, 195 social): dev in the
`v1.10.1-alpha.1` release run (`48536480259`, 2026-12-10), production in the `v1.10.1` one
(`49012464755`, 2026-12-12). Both estates have deployed many releases since, never back to a build older
than the baselines, and now log "the baseline itself is recorded".

**Proof 2 was read 2027-01-02 and FAILS**: both estates hold the same 90 real differences from baseline +
newer files (21 foreign keys and 11 CHECKs a fresh database would lack, among others;
[list](../infrastructure/migration-baseline.md#proof-2-read-2027-01-02-both-estates-differ-from-the-baselines-in-substance)).

**Left, in this order:**

1. New migrations that make baseline + newer files equal the estates (recommended: the live side is right for
   keys, CHECKs, types and the 5 indexes; drop the redundant `IDX_...` duplicates from the entities; the
   `users_pre_wp3` table is the owner's), then `compare` exits 0 on both.
2. Then, and only then, the deletion pull request: the files go, the `canari:replaces` lines stay (they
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

**Proof 2 - the live schema is the baseline's schema** (the one thing no log can show): a schema-only dump
of each estate, compared by one command with the baselines + the files of the release that estate runs,
built on a throwaway database ([how it compares](../infrastructure/migration-baseline.md#comparing-a-live-estate)).
The services' dependencies must be installed, as for `check`.

```sh
git fetch -f origin tag prod-released tag dev-deployed tag v1.9.2
pg_dump --schema-only --no-owner --no-privileges <prod connection> > prod.sql   # read-only
bun tools/migration-baseline/cli.mjs compare prod.sql --release prod-released
# and dev: dev.sql, --release dev-deployed
```

Any block it prints is either an object a migration forgot (fix it in a NEW migration first) or drift on the
box (name it). The deletion does not proceed over a difference.

**Not in this entry:** dropping dead objects (built).

**Code owed in the same pull request:** the runner's "unused" state (tables exist, no replaced file
recorded, no baseline row: it runs the replaced files from disk, and is already refused in production by
`BASELINE_UNUSED_IN_PRODUCTION`) has nothing to run once they are deleted, so it must become a typed
refusal everywhere, with its test and a mutation proof like the other states.

### P3 - drop `lydia_enrolled_businesses."enrolledAt"`, the one dead object left (the owner's verdict)

Found by `bun tools/migration-baseline/churn.mjs`: filled by `DEFAULT now()` in migration `168`, never named by
`lydia-contract-flux.ts`. Write-only, and probably an intentional audit stamp, so **the verdict is the owner's, parked in [open-questions](../open-questions.md)**: drop it
only if nothing is to be audited (a one-line column drop in a held social migration once decided). Indexes were NOT scanned
by the churn tool: the lead reads `tools/read-only-sql/unused-indexes.sql` on production once its counters span a
release cycle.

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

### Built 2026-12-31 - a partial unique index on tier keys (migration 271, not held: lead decision 2026-12-31)

The read-only count ran on 2026-12-31 on dev AND production: 0 duplicated keys on both (both queries of
`tools/read-only-sql/membership-tier-key-duplicates.sql`). Social `271` builds the two partial unique
indexes (named tier, and the base tier's NULL key), with an integration spec (a duplicate is refused, the
advisory-lock path still works, a replay is a no-op) and `ProductsService.guardTierKeyRace`, which answers
the driver's refusal as the existing typed `TIER_VARIANT_EXISTS` / `TIER_BASE_EXISTS`
([cotisations](../cotisations-tiers.md)). It is deleted from this entry when it ships.

### The two drops that waited for `prod-released` to carry `1.12.5`: approved 2027-01-01, run with the `1.12.6` line

`prod-released` is `v1.12.5`, whose tree maps neither object (re-checked: the group-member entity has no `role`,
and no code of the image names `association_push_mutes`). Chat-delivery `250` drops `dm_group_members.role` and
`dm_group_members_role_enum`; social `272` drops `canari_push_mute_to_bell()` (after its trigger) and
`association_push_mutes`, and the erasure coverage no longer lists the table, which closes the accepted
erasure window ([register](../compliance/register-of-processing.md)). Each header carries its COUNT BEFORE,
rollback floor (`1.12.5`) and rollback note, and each has an integration spec run by its service's CI job. **Their approval lines are merged (`infrastructure/migration-approvals.txt`), with core `060` and social `273`: they run on dev with the `1.12.6` pre-release and on production with its stable. Delete this section after the production read.**

Lead's read-only production proof, 2027-01-01: `association_push_mutes` holds 4 rows, all with a matching `account_bells`
row at level `none` (0 rows without one; the mirror trigger is present), so 272 loses no choice; `dm_group_members.role`
is `member` on 1288 rows and nothing else, so 250 loses no admin marker. Dev: 0 mute rows, 203 role rows.

### P2 - the fresh database the migrations build lacks keys and checks the estates have (proof 2, 2027-01-02, #5675)

Dev and production are identical. 323 compare blocks: 233 name-only (normalised), 0 column order, **90 real**: 21 foreign keys and 11 CHECKs missing from baseline plus newer (the generator syncs entities before replaying the chain, so `CREATE TABLE IF NOT EXISTS` does nothing), `timestamp` against `timestamptz` on about 11 columns, `varchar` lengths, 5 indexes only live, 35 duplicate indexes only in the baseline. Live is right. **Next:** migrations aligning the baseline with the estates (keys, CHECKs, types, the 5 indexes), drop the duplicate entity `@Index`, THEN the deletion pull request. The `users_pre_wp3` table is [parked](../open-questions.md#decision-owed---delete-the-users_pre_wp3-table-parked-2027-01-02). Keep the compared schema dumps until the aligning migrations are read.
