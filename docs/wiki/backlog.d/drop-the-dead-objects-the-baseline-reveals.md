## P3 - drop the objects the final schema carries that no code reads or writes

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

Found by `bun tools/migration-baseline/churn.mjs` while building the
[baseline](../infrastructure/migration-baseline.md#what-the-final-schema-carries-that-nothing-reads): tables and
columns added by migrations whose name appears in no service source (entities, raw SQL, services; specs
excluded), then grepped by hand. **None is dropped in the baseline change**; removal is ONE reviewed
migration, held for the owner like any drop, written after the evidence below is re-run.

| Object | Evidence | Verdict |
| --- | --- | --- |
| table `association_categories`, column `associations."categoryId"` | named only by migrations `021` (creates) and `147` (comment: left in place on purpose, so a rolled-back server still boots) and by specs (`poster.integration.spec.ts`, `account-erasure.coverage.spec.ts`); no entity, no service | dead; already its own entry: [drop the global association categories](drop-the-global-association-categories.md) - do it in THAT migration, not twice |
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
