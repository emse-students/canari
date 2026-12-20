# VSS dossiers: the life cycle entries (slice 4, 2026-12-19)

Part of [vss-dossiers](vss-dossiers.md), split to stay under the page budget: the entry table there lists
a single row; this page holds the nine entries and the rules around them. The product side is in
[vss-reporting](../vss-reporting.md#life-of-a-dossier), the choices in
[the decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md).

| Entry | By | Effect |
| --- | --- | --- |
| `take-charge` | a referent | state `taken` by the writer; from received, or from taken by another referent |
| `close` | a referent | state `closed`, carries the retention in years (1 to 30); from received or taken |
| `reopen` | a referent | closed back to `taken`, by the one who reopens |
| `extend-retention` | a referent | closed only, and only to a number of years strictly greater |
| `withdraw` | depositor | state `withdrawn`; from received or taken only; erases nothing |
| `erase-request` | depositor | marks the dossier for erase after the scheme's delay; once |
| `erase-cancel` | depositor | takes a pending erase back; needs one pending |
| `consent` | depositor | opens (or, with `granted` false, closes) ONE export; its text says what it covers |
| `export-record` | a referent | records that an export was made; needs an open consent, and closes it |

- **The life cycle entries** are types 8 to 16 under the SAME label `canari-vss-dossier-v1`: an older build
  reads them as an unknown type and answers `update-required`, never as garbage. Like every other
  rule here they are judged by the core AND by the server in the same transaction, kept equal by the
  shared fixtures (`vss-life-vectors.txt` and `vss-life-story.txt`, written by the Rust tests and read
  by both suites). An entry that breaks a state rule is VOID, never fatal (`Subject` for a wrong state,
  `Authority` for a wrong writer, `Payload` for years out of 1 to 30). Messages are never refused by a
  state. `consent` and `export-record` carry a sealed text like a message, so the referents' phones
  and the depositor's read what a consent covers, and a build that cannot read them says so rather than
  guess. The notes log refuses types 8 to 16.
- **What the server keeps** is derived from the replayed log, never trusted from a client: `state`,
  `closedWeek`, `retentionYears`, `destroyWeek`, `eraseDueWeek`, `reminded` and a `held` flag, in weeks
  only. The retention and the erase delay are those of the SIGNED form the dossier was FILED under (its
  hash is in the `open` entry), read ONCE at deposit and kept on the dossier's row: a deposit under a form
  the scheme never published is refused, and the depositor's later gestures never read a document, so a
  backup that lost one cannot block them. The chain head's document is not consulted. The dates served beside a
  log only DRAW a date on the phone: a server that lied about one could misdraw it, never make a phone act.

## Destroyed dossiers and the phones

The sweep's delete also writes a tombstone (an opaque id, a week, one pending row per reader device; no
content). A read of a destroyed dossier answers 410 `destroyed` to an account with a pending device;
`GET /vss/dispositifs/:id/destroyed?device=` lists a device's pending ids and
`POST /vss/dispositifs/:id/destroyed/ack` (`{device, dossiers}`, idempotent) confirms them, after the
phone deleted their files. The tombstone is deleted with its last pending row; a device leaving the
chain loses its rows. A device the depositor removed from the readers gets a REVOCATION row (no
foreign key to the dossier) and names the dossier in the same list. The list is paged (256 ids, ordered, a
cursor `after`), each id with the `generation` of its row, and the ack takes at most one page of
`{id, generation}` pairs: it deletes rows of that generation or older and answers the ids it really deleted,
which are the only ones the phone drops (it notes the listed ids in a durable ledger first). A phone forgets ONLY what is named this way, never an
absence or a 404.
