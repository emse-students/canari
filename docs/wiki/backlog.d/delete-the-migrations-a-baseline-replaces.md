## P3 - delete the migration files each baseline replaces, once production and dev are proven past them

target: 1.10.2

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

**Not in this entry:** dropping dead objects ([own entry](drop-the-dead-objects-the-baseline-reveals.md)).

**Code owed in the same pull request:** the runner's "unused" state (tables exist, no replaced file
recorded, no baseline row: it runs the replaced files from disk, and is already refused in production by
`BASELINE_UNUSED_IN_PRODUCTION`) has nothing to run once they are deleted, so it must become a typed
refusal everywhere, with its test and a mutation proof like the other states.
