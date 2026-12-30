# list-import

One-off import of historical campaign LISTS (`associations` rows with `type = 'list'`) with their
logos, and correction of the `promo` year of existing lists. Owner-approved 2026-12-30: one
controlled operation, rehearsed on dev first, driven by an allowlist file, adversarially reviewed
([production data repairs](../../docs/wiki/decisions/owner-decisions-of-2026-11-18.md)). The tool
never runs by itself: the lead runs it.

## Why the HTTP API and not SQL (path A)

Every write goes through the routes the app itself uses, so every rule, log and journal applies:
the slug derivation, the one-active-name-per-space check, the default audience copied from the
governing BDE, the `dependency_journal` line, the media upload and its release bookkeeping. A SQL
and media path would have to reimplement each of them and would write no journal. The API can do
all of it:

| Step | Route |
| --- | --- |
| create the list, governed by the BDE | `POST /api/associations` `{name, type: 'list', promo?, parentAssociationId: <BDE>}` |
| upload the logo (an ordinary logo, `logoMediaId` + `/api/media/public/<id>`) | `POST /api/associations/:id/logo` |
| show it under the BDS or BDA | `PUT /api/associations/spaces/dependencies/:id` `{parentAssociationId: <BDE>, displayParentAssociationId: <bureau>}` |
| correct a promo | `PATCH /api/associations/:id` `{promo}` |

## The model (do not confuse the two parents)

- `parentAssociationId` = the GOVERNING BDE, always the BDE here.
- `displayParentAssociationId` = the bureau the list is SHOWN under (BDS or BDA); null for a BDE list.
- `name2` / `logoMediaId2` are the list's own fake "second theme", NOT another bureau: untouched.
- Nothing in Canari marks a list as "elected": there is no such field, and none is invented. An
  elected list is simply one the input chooses to name.

## The account

ONE token for ONE account, which must be BOTH:

1. a **platform admin** (the dependency route is `GlobalAdminGuard`), and
2. **seated in the BDE holding `MANAGE_ASSO`** (the platform admin does not act inside an
   association without membership, owner 2026-12-24; the BDE's `MANAGE_ASSO` is the super-admin tier
   over the lists it governs, which is what lets it set a promo and upload a logo on them).

The token is an access token (short-lived; the app keeps it in memory and publishes it in the
`canari_ws_token` cookie), given as `CANARI_ADMIN_TOKEN`, or as `CANARI_ADMIN_TOKEN_FILE` naming a
file the operator may refresh during a long pass (it is re-read on every request). A 401 or 403 stops
the pass at once. Never commit a token; the tool never prints it.

## Input (TSV, tab-separated, `#` lines ignored)

```
action	bureau	promo	name	logo_path	current_name	current_promo
create	BDS	2019	Liste Aurore	aurore.png		
create	BDE		Liste Parodie			
set-promo		2020			Liste Zenith	2019
```

- `create`: `bureau` (BDE, BDS, BDA) and `name` required; `promo` empty = no promo (a parody list);
  `logo_path` optional, relative to `--logos`, png/jpg/webp up to 2 MB.
- `set-promo`: `current_name` + `current_promo` must match exactly ONE list; `promo` is the new year
  (empty clears it); `bureau` is optional and only tells two homonyms apart.

## Rules the tool enforces

- **Idempotent from durable state.** A create whose (name, promo, bureau) exists is skipped and
  reported, never duplicated (names compared case, accent-form and spacing insensitive). An existing
  list missing the logo the row names gets only that one write. A set-promo rerun finds the new
  promo already there and skips.
- **All or nothing before any write.** A set-promo matching zero or several lists, a duplicate row,
  a same name and promo under another bureau, a missing or oversized logo: the whole run is refused
  with every problem listed, and nothing is written.
- **Dry-run, then a hash.** `--dry-run` prints the resolved bureaux (slug and id), every planned write
  and `[plan] hash <16 hex>`. A real pass needs `--confirm-plan <that hash>` and recomputes the plan
  from the server's CURRENT state: if the input or the server moved since, the hash differs and the
  pass is refused.
- **Per-row logging.** Every row logs its entry, decision and error; a failing row is caught and the
  pass goes on (except 401/403, systemic), ending with a `[summary]` line. Exit 1 if any row failed.

## Commands

Dev rehearsal (the dev host, a dev admin account seated in the dev BDE; slugs as seen on dev):

```sh
export CANARI_ADMIN_TOKEN_FILE=<file holding the access token>
bun tools/list-import/import.mjs --input lists.tsv --logos ./logos --base https://<dev host> \
  --bde-slug <bde> --bds-slug <bds> --bda-slug <bda> --dry-run
# read it, then give the hash back:
bun tools/list-import/import.mjs --input lists.tsv --logos ./logos --base https://<dev host> \
  --bde-slug <bde> --bds-slug <bds> --bda-slug <bda> --confirm-plan <hash>
```

Production is the same command with `--base` on the production host and a production token, after
the four conditions (rows backed up first, the allowlist = the input file, a passing dev rehearsal,
the adversarial review). Rerun the dry-run on production: its hash is its own.

## Recovering

A create is three calls (create, logo, label). If one fails after the create, the log names the id
(`list <id> was created, finish it by hand`). A rerun then REFUSES that BDS or BDA row ("already
exists under another bureau", because the list is still shown under the BDE): finish the label in the
Dependencies panel of the admin area, or delete the list in the app and rerun. A BDE row that only
lacks its logo is completed by the rerun.

## Tests

`bun test tools/list-import` - the planning (parse, match, skip, refuse) and the whole run against an
in-memory fake server, including the second pass writing nothing.
