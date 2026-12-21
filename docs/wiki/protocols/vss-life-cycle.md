# VSS dossiers: the life cycle entries (slice 4, 2026-12-19)

Part of [vss-dossiers](vss-dossiers.md), split to stay under the page budget: the entry table there lists
a single row; this page holds the nine entries and the rules around them. The product side is in
[vss-reporting](../vss-reporting.md#life-of-a-dossier), the choices in
[the decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md); an extension does not outlive a
reopen ([decision](../decisions/2026-12-20/vss-an-extension-does-not-survive-a-reopen.md)).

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

## Read on dev, 2026-12-20 (1.12.1-alpha.2): PASS

The dev reading of slice 4 ([#5063](https://github.com/emse-students/canari/pull/5063)), taken on the bench
with two test accounts, a referent phone (the Mi 9T) and the dev estate. Exercised:

- an anonymous deposit, whose acknowledgement states the 14-day delay;
- take charge;
- close: `destroyWeek` is the close week plus 5 years;
- an extend to fewer years refused, and an extend to 7 accepted;
- reopen;
- consent, then a PDF export on the Mi 9T through Android's save sheet: the PDF holds the report, the
  conversation and the consent and export entries, and one consent buys exactly one export;
- an erase request (`eraseDueWeek` is 14 days on, rounded to a Monday) and its cancel;
- withdraw: `destroyWeek` is the withdrawal week plus the filed 5 years;
- a manual `sweepOnce` with a due dossier: erased 1, a tombstone with one pending device row; the phone then
  forgot it at the next unlock ("forgot 1 dossiers") and the tombstone and device rows went to 0.

NOT exercised on the bench, covered by the integration specs only: excluding a referent, re-adding and
excluding them again; an app kill between the acknowledgement and the drop; paging past 256 ids; a restore;
a hand-back hold.

Two defects were found, both fixed in the pull request that records this reading:

1. **No in-app entry into the referents' space.** `/vss/referents` was reachable only through the
   `activity` push link. The Menu now shows an "Espace des référents" tile in Services to an account that
   holds a seat (`listMySchemes()` not empty, a scheme whose root has not opened it yet included); a failed
   probe hides the row and logs. It is drawn on the web too, where the space tells the referent it opens on
   a phone.
2. **The extension input accepted a doomed value, and the refusal said "try again".** 3 years on a closed
   dossier kept 5 was confirmed, the core voided it (`dossier entry 3 is void: Subject`), nothing was
   written, and the page showed the generic retry, which can never succeed. The input now refuses a value at
   or below the current retention and anything outside 1 to 30 BEFORE the confirmation, with the minimum
   named. And every refusal of a life cycle write has its own words, classified by its code, never by its
   text: the core's `would-be-void`, `rekey-first`, `key-absent`, `device-mismatch`, `locked`, and the
   server's `retention`, `not-your-device`, `idle` (and `full`, already worded). The generic retry stays
   for transport failures. The core carries the void reason across the wasm and Tauri boundary since 2026-12-21: the code is
   `would-be-void:<rule>` (the core's `VoidReason`, kebab-cased), parsed by `parseRefusal`, and the wording
   gives `author`, `authority` and `proposal` their own message, any other rule the "the dossier moved on" one.

## Read on dev, 2026-12-21 (1.12.1-alpha.3): the referent menu entry, PASS

- **Referent:** on the Mi 9T (alpha.3 installed over alpha.2, data kept), Alpha's Menu > Services shows "Espace des référents". The tile opens `/vss/referents` behind the biometric door, and the device credential unlocks it.
- **Non-referent:** Beta's Menu on the dev web has no tile. On a fresh load the probe `GET /api/vss/dispositifs` answers 200 with an empty list, so the tile is hidden because the account has no seat, not because the probe failed.
- **Extension guard:** on a test dossier filed, taken in charge and closed with 5 years of retention:
  - 5 and 3 disable the button with "La durée doit dépasser les 5 années déjà prévues.";
  - 31 disables it with "Indiquez un nombre entier d'années, de 1 à 30.";
  - 7 enables it.
  - Nothing was submitted.
- **Not exercised:** a seat granted while the Menu is already open (the memo is unit-tested in `api.seat.test.ts`); the iPhone (its WebDriverAgent was not running).
