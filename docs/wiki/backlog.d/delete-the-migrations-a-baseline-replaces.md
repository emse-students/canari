## P3 - delete the migration files each baseline replaces, once production and dev are proven past them

target: 1.10.1

The baselines ([migration-baseline](../infrastructure/migration-baseline.md), decision
[2026-12-09](../decisions/2026-12-09/migrations-are-consolidated-into-a-baseline.md)) ship WITH the old
files, so this release changes nothing for a database that has them. This entry is the follow-up that
makes the consolidation real: delete `apps/*/src/migrations/*.sql` named by a `canari:replaces` line
(about 305 files), in one reviewed pull request. It is gated on facts, never on a date.

**Safest order**

1. The release carrying the baselines is installed on dev, then production. Each baseline is only
   RECORDED (state "past"); the logs say so.
2. One release cycle passes with no rollback to a build older than the baselines.
3. The lead runs the READ-ONLY proofs below on production AND dev, and pastes the outputs here.
4. Then, and only then, the deletion pull request: the files go, the `canari:replaces` lines stay (they
   are what the "past" check reads, from the ledger, never from disk), and `canari:cut` may move.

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
recorded: it runs the replaced files from disk) has nothing to run once they are deleted, so it must become
a typed refusal there, with its test and a mutation proof like the other states.
