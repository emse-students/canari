# Seeding cotisations from a legacy estate

Part of [cotisations](cotisations.md). A member who paid before Canari existed holds no tag, and the
association's only record is a file. `legacy_cotisations` (migration `059`, entity `LegacyCotisation`)
stages one row per legacy cotisant and waits for them to sign in. **A one-shot grant was not an
option**: it could only serve accounts that already exist, and most legacy cotisants have none yet.

## The key

`normalizeMatchKey(lastName, firstName, promo)` (`users/legacy-cotisation.util.ts`) is the ONE
implementation, shared by import and claim: two spellings of the key would match nothing rather than
match wrongly.

- Neither legacy estate carries an email and Canari's `users` table has none, so `(lastName,
  firstName, promo)` is the only key. The promo is load-bearing (the same name appears in two year
  groups of the BDE sheet), so a user with no promo is skipped, never matched on the name alone.
- The promo conventions of the identity provider, the Cercle legacy base and the directory export
  agree at offset 0; a graduation year where a source stored an entry year would make every key wrong
  with nothing to report it.
- **A name carrying `?` is refused.** Le Cercle's legacy base lost every non-ASCII byte before export,
  each accented letter becoming two literal `?`. Stripped like punctuation, `"Cl??ment"` yields the
  valid-looking `cl ment` that no sign-in can match, silently losing the cotisant. The import repairs
  them against a directory export with intact accents (`--repair-names`): a `?` run becomes one
  wildcard per two characters and only a **unique** hit is accepted; none or several refuses the row.

## The claim runs on every sign-in

`LegacyCotisationService.claimFor`, called by core-service after the OIDC upsert through `POST
internal/legacy-cotisations/claim` (`X-Internal-Secret`).

- **Not on first login, deliberately.** The claim terminates on `claimedByUserId`, durable state, not
  on the account being new. Keyed on creation it would strand every user who signed in before their
  list was loaded and could never retry a grant that failed once. A user with nothing waiting costs one
  indexed `matchKey` lookup returning no rows.
- The grant goes through `grantCotisant` with `grantedBy: 'system:legacy-import'` and the provenance in
  `metadata`, so it appears in the roster like a manual grant. It is granted BEFORE the row is closed:
  `grantOrRenew` upserts, so a crash between the two costs a repeated grant, where closing first would
  cost the cotisation.
- A grant that throws leaves the row pending (retried at the next sign-in); each row is caught on its
  own. **The claim never throws**: a cotisation that cannot be granted must not cost somebody their
  sign-in.

| Situation | What happens | Why |
| --- | --- | --- |
| The user already holds a tag from that association | Row closed `already-held`, nothing granted | The sibling XOR in `grantCotisant` would take away the tier they paid for; this is the ordinary case, not an edge one. An orphan tag counts as held ([tiers](cotisations-tiers.md#a-tier-deleted-while-people-still-hold-it)) |
| Two source rows normalize to one key | Import **refused**, nothing written | Resolved in front of whoever can read the file, not by coin flip at a sign-in months later. Partial unique index on `(matchKey, associationId) WHERE "claimedByUserId" IS NULL` |
| A second account matches an already-claimed row | Logged `CONFLICT`, nothing granted | A real homonym or a duplicated source row; both need a human |

## Loading a source

`apps/social-service/scripts/import-legacy-cotisations.ts`, run by hand, never on a schedule (both
sources are frozen exports of replaced systems). Re-running stages nothing new.

```sh
bun scripts/import-legacy-cotisations.ts --source bde --file "<cotisants>.xlsx" --promo-1a 2025 --dry-run
bun scripts/import-legacy-cotisations.ts --source cercle --file legacy-readonly-backup.db \
    --repair-names promo.csv --dry-run
```

| Source | Shape | Staged | Tier |
| --- | --- | --- | --- |
| BDE spreadsheet | three year-group blocks side by side, `NOM / Prenom / Cotisation` | rows marked `oui` only | base (`variantKey: null`) |
| Le Cercle legacy SQLite | one `transaction` row against consommable `2`, "Cotisation Cercle" | every buyer | `avec-alcool` |

- **A year group is a position in the sheet, never a promo**, so `--promo-1a` is required, not
  inferred: next year's sheet has the same blocks and different promos.
- **The Cercle price must not be read as a tier.** The avec/sans-alcool split post-dates the legacy
  estate, where one cotisation always carried alcohol, and the nominal amount only tracks inflation.
  The consommable is asserted **by name** before anything is read, so a dump numbering its products
  differently fails loudly.
- Both associations are `lifetime`, which is what makes a historical list meaningful: the tag carries
  no year and never expires.
- **Rows the import refused STAY EXCLUDED** (owner decision): an empty `Cotisation` cell between filled
  neighbours, and names with accents no directory entry resolves. No hand-added row is owed; one who
  pays later uses the ordinary shop path.
- **The newest promo cohort is unserved by design**: 1A who arrived after the lists were frozen pay
  through the shop, and the membership products' `isActive = false` is deliberate (owner decision).

### Loading a DEPLOYED estate: `--emit-sql`

A deployed database publishes no port ([databases](infrastructure/databases.md)), and lifting a
production password onto a workstation to open a tunnel buys nothing, so the script renders the load
and `psql` applies it from the box:

```sh
bun scripts/import-legacy-cotisations.ts --source cercle --file legacy-readonly-backup.db \
    --repair-names promo.csv --emit-sql <outside-the-tree>/cercle.sql
```

**The emitted file names real people and this repository is public**: write it outside the tree (the
file says so in its header). The transaction is the same load, not a weaker one:

- **It carries its own preconditions.** A `DO` block raises unless the association exists, has
  cotisation enabled and has the named tier in its catalogue; the last matters because `grantCotisant`
  validates the tier at every claim, so a load naming a missing tier stages cleanly then refuses each
  member separately.
- **The association id is resolved by the statement**, never interpolated: the two estates run the same
  schema with different ids, and a file carrying one uuid would apply to the other and attach every row
  to the wrong association.
- **It is idempotent on the same partial index the connected path uses**: a re-run stages nothing
  twice and never reopens a claimed row.
- `ON_ERROR_STOP=1` is mandatory, because without it `psql` carries on after a failed statement and
  buries the real error under identical "transaction is aborted" ones.

## Reading the staging table (`/admin/legacy-cotisations`)

A claim that grants nothing is invisible to the user. This screen (global admin only: the table spans
every estate loaded and names people with no account) answers "why has this person not got their tag"
by showing **`sourceLabel` and `matchKey` on the same row**: the gap between the two spellings is nearly
always the answer (a destroyed accent, a compound name, a promo written as a year group). The search
box spans both columns, so an accent-free query finds an accented row.

| Tab | Rows | Meaning |
| --- | --- | --- |
| Waiting | `claimedByUserId IS NULL` | nobody matching has signed in yet; the ordinary state |
| Granted | `claimedByUserId IS NOT NULL` | `metadata.disposition`: `granted`, or `already-held` when Canari already knew a cotisation and the row closed without touching it |
| Namesakes | more than one row per `(matchKey, associationId)` | two people normalize to one key, or a source row was duplicated; nothing can resolve this alone (the first to sign in takes the cotisation) so a human must look |

The namesake count is a window function, not a flag, because the pending-only unique index lets a second
row exist for a key the moment the first is claimed, which is exactly the homonym case. The three
tallies span the whole table, never the filtered page.

**`already-held` is the dominant case, not the rare one**: most staged rows with an account belong to
somebody who already paid through Canari, so the guard against the XOR taking their tier is load-bearing
on first contact with real data. An empty Granted tab after sign-ins and a broken claim look identical;
check the claimed tab moves off zero.
