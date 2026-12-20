# VSS: the life cycle of a dossier (2026-12-19)

**Charter**: principle 1 (your messages are yours) and principle 2 (the essential is never lost),
[principes](../../../principes.md), in that order. Owner answers of the day, recorded so they are not
asked again: slice 4 is built now, for `1.12.2`; retention is 5 years after closure and the erase delay
14 days, each changeable per scheme; no demonstration scheme in production; the reporting scheme is on
in production from `1.12.1` with no scheme; nothing of a report is ever written on the depositor's phone.

**What was built**, [vss-reporting](../../vss-reporting.md#life-of-a-dossier) and
[the protocol](../../protocols/vss-dossiers.md): nine new signed entry types (take charge, close, reopen,
extend, withdraw, erase request, erase cancel, consent, export record) judged by the Rust core and by the
server in the same transaction; the server keeps only weeks; a daily sweep deletes by an allowlist of
durable state; one neutral reminder; the PDF is drawn on the referent's phone after the depositor's
consent.

## The choices taken alone (each reversible, listed for the owner to overrule)

1. **Where principle 1 and principle 2 meet, the depositor's say wins.** Erase and withdraw are two
   gestures with separate confirmations; erase waits the scheme's delay, is announced in the
   acknowledgement and on the button, and is cancellable from any device with the code. A pressured erase
   can be undone; an erase nobody can cancel could not.
2. **Cancelling an erase and asking for one are the depositor's alone**, in the core and on the server
   (`Authority` void for a referent). A referent cannot cancel an erase to keep a dossier.
3. **Consent is one-shot.** One `consent` allows ONE export; the `export-record` closes it, and an
   `export-record` without an open consent is void. The depositor can take a consent back (`granted`
   false). The consent's text says what it covers (the report and the conversation, as a PDF, without
   attachments), and the export record says what the file contained.
4. **Messages are never refused by a state.** A withdrawn or closed dossier still takes messages: the
   person must always be able to write to the referents, and the referents to answer.
5. **Withdraw is possible only while the dossier is open** (received or taken). Once closed there is
   nothing left to stop; the person's means then is the erase. **A withdrawal starts the retention**
   (review of 2026-12-19): every closing act is void after it, so without this a withdrawn dossier would
   be kept for ever. The server sets `destroyWeek` = the withdrawal week plus the dossier's retention,
   in the same transaction as the entry, and `deletableIn` allows a withdrawn dossier past it. **A
   dossier left `received` for ever stays as it is**: the reminder is the answer, and the machine never
   guesses that nobody is coming back.
6. **A reopened dossier is taken in charge by the referent who reopens it.** A take-charge may be handed
   over to another referent; a referent cannot take charge of a dossier they already hold.
7. **Retention is bounded 1 to 30 years, the erase delay 1 to 365 days**, in the signed document and in
   the close entry; out of bounds, the document is refused before it is signed and an entry is void
   (`Payload`). An extension can only raise the number.
8. **Deadlines are rounded later.** Weeks are Mondays: the destruction week is the first Monday on or
   after the end of the closure week plus N calendar years, the erase-due week the first Monday on or
   after the end of the request week plus the delay. The server never destroys earlier than a person was
   told.
9. **The server's dates only draw a date.** The state and the closure years come from the signed log. The
   core cannot verify the years of a `close` against the document, so the SERVER does: a closure shorter
   than the retention of the form the dossier was filed under is refused (`retention`); a closure may
   only keep a dossier longer, as the privacy policy says (extension only). The numbers (retention,
   erase delay) are read from the dossier's OWN filed form, the hash in its `open` entry, never from the
   scheme's current form: the depositor was shown those. A form that is missing, unparseable or out of
   bounds is refused with an error log carrying a code alone, never replaced by a default, since a
   deletion is decided from it. A server serving a false week could misdraw a date, never make a phone
   write or erase.
10. **The sweep deletes by allowlist** (`deletableIn`: erase due, or closed or withdrawn and destruction
    week past), reads its candidates by keyset on the id (rows it keeps can never hide the ones behind
    them), re-judges every candidate in the statement that deletes it, and isolates each dossier. Its errors are
    logged by code only: no line names a dossier, a scheme or a path.
11. **The reminder is a signal, not a clock for the data**: one neutral push to the root, two weeks after
    the opening of a dossier still `received`, once, whatever the retries (`reminded` is set in the same
    transaction).
12. **New entry types under the same label.** No `v2`: an older build answers `update-required` to a
    type it does not know. The notes log refuses the life cycle types.
13. **The export is recorded BEFORE it is drawn.** The phone reads the log again, appends the export
    record, and only when the server accepted it (and the record stands in the log) draws and saves the
    file: a consent withdrawn or used by a colleague, or a record that fails, means no file. **The export
    PDF names no scheme, date or dossier** (file `export.pdf`) and lists attachments as not
    included; the file is saved in clear in the downloads of the referent's phone, which the screen says.

## Three guards added by the second review (2026-12-19)

- **A form is validated where it is published.** The server refuses a `publish-form` whose numbers fail
  `schemeNumbers` (code `form-numbers`, error log with the fault code only). Otherwise a bad form would
  make every later erase or withdrawal of the dossiers filed under it refuse, a referent-controlled input
  vetoing the depositor's safeguards.
- **The close lower bound runs on every route.** It sits in `keepLife`, which the append and the
  restore (hand-back) routes both run, so neither is a way round it.
- **An export record is never sent again blindly.** `retry()` drops an in-doubt `export-record` and
  reads the log again: re-sending it would record an export with no file behind it. If the first send DID
  land, the log shows the export and the consent is used up; the depositor then gives a new consent. That
  is the safe direction (principle 1): at worst an export is asked for twice, never recorded without a
  file.

## Guards added by the third review (2026-12-20)

- **A referent phone forgets only what the server NAMES as destroyed (fourth review, 2026-12-20).** The
  first version deleted what a scheme's list no longer held, which is a denylist: the list depends on the
  chain and on the reader rows, and a backup restore loses both, so an empty list after a restore (before
  this phone's add-device, or before a deposit whose last copy this phone holds) would have emptied the
  phone. Now the sweep writes a TOMBSTONE in the same statement as its compare-and-delete (an opaque id
  and a week, no content, plus one pending row per reader device, read before the cascade removes them).
  A read of a destroyed dossier answers 410 `destroyed` (only to an account with a pending device; a
  404 says nothing), and `GET /dispositifs/:id/destroyed?device=` lists a device's pending ids. The phone
  deletes the files of exactly those ids (one Rust command, by id, no scan, no replay), then confirms
  (`POST .../destroyed/ack`, idempotent, only for a device the account has in the chain), which deletes
  its pending row; **the tombstone goes with the last row**, so the opaque id of an erased report is kept
  only until every referent device confirmed (principle 1), and contains no content. **A device removed
  from the chain loses its pending rows**: its removal is the proof it will never confirm. This runs
  after every chain write (append and hand-back) against the chain as kept, rather than in the
  remove-device handler, so it holds whatever path removed the device and needs no second rule. A restore
  that loses tombstones makes phones KEEP their files: the conservative side. The phone forgets nothing
  while its chain is mid-handover or when the signed-in account is not the open space's, and a failure to
  forget is logged and never aborts the walk. (The destroyed list is its own route, not a field of the
  dossier list, so builds already reading that list are untouched.)
- **A removed referent is told too (fifth review, 2026-12-20).** When the depositor excludes a device, the
  readers shrink and a plain read answers it a 404: nothing would tell its phone to forget the log and the
  notes, and a later erase would not reach it (the sweep only owes confirmations to CURRENT readers). So
  the transaction that shrinks the readers writes a REVOCATION (`vss_dossier_revocations`: dossier id,
  scheme, device; no foreign key to the dossier, so the notice survives its destruction; no content). The
  device's forget list is its pending destroyed ids UNION its revoked ids, the ack deletes from both, and
  the phone drops them exactly as for a 410; a read by a revoked device keeps answering 404 (no oracle). A
  device re-added as a reader loses its notice, and a device that left the chain loses it too (its removal
  is the proof it will never confirm). The list is paged (256 ids, ordered by id, a cursor `after`), and
  the phone drops and confirms one page before asking for the next, so a device with any number pending
  can always confirm (the confirmation is capped at one page); the cursor only moves forward, so the
  loop ends even when a confirmation fails, and it stops at the first page that could not be forgotten.
- **A confirmation is bound to what was listed (sixth review).** Every pending row and every notice carries a
  `generation`: the next value of the sequence `vss_forget_generation` (a logical counter, never a clock, and a dump carries it, which a transaction id would not across a restore; it is on both tables
  because a tombstone's device rows are written once by the sweep, but one device can hold a pending row AND a
  notice for the same dossier, and the list names one generation per dossier, the newest). The list returns
  `{id, generation}`, the ack takes the same pairs and deletes only rows of that generation or older, and answers
  WHICH ids it really deleted. So a notice written after the list (the device was re-added, then excluded again)
  is never deleted by a stale confirmation, and the phone is told again. The phone drops EXACTLY the confirmed
  ids: it writes the listed ids into a durable ledger (`forgetting-<scheme>.txt`, Rust side) BEFORE it
  confirms, drops what the server confirmed, keeps what it did not (a re-added dossier it still reads), then
  clears the ledger. A confirmation whose answer was lost, or a drop that failed, leaves the ledger: the next
  walk settles it FIRST, dropping an id whose read now answers 404 or 410 (the server named it once and no
  longer lets this device read it) and keeping one it still reads.
- **One lock order for every writer of these rows.** The confirmation takes the scheme FOR SHARE first (like
  every other writer) and checks the device under it; the confirmation and the release of a departed device
  delete in ONE fixed order, the revocations then the tombstone devices, each by dossier id, so two
  statements over the same device's rows can never wait on each other.
- **Pending rows are for devices in post, ordered by a lock.** The sweep locks the scheme FOR SHARE, reads
  the chain under that lock and writes pending rows only for reader devices the chain holds in post. A
  chain write that removes a device takes the same lock FOR UPDATE and releases the rows owed by devices
  no longer in post after it. Either the removal commits first (the sweep reads the new chain) or it waits
  until the sweep commits (its own release then removes the row): no order strands a row.
- **The gap, stated.** A hold keeps a dossier's ERASE while the depositor never writes again, and nothing
  tells the depositor (an anonymous person with no channel) that the erase waits on them. The retention
  still runs, so the dossier is destroyed at its end whatever the hold; only the depositor's request is
  deferred, never lost, on the conservative side.
- **The depositor's gestures never depend on a referent document.** The numbers of the form a report is
  filed under (retention, erase delay) are read ONCE at deposit and kept on the dossier's row; a deposit
  under a form the scheme never published is refused (`form`). Erase, withdrawal and closure read the
  row, so a backup that lost the document cannot block them. Migration 237 backfills the defaults (5 and 14) on
  every earlier row: a form signed before this version carried no numbers, so the defaults ARE its numbers.
  There is one path and no fallback.
- **A restore holds the ERASE of a dossier, on proof.** `held` is set only when a hand-back actually adds
  an `erase-request` or `erase-cancel`: the core rules make the depositor alone their author, so a referent (or
  a stolen referent phone) can never raise it, and handing back an entry the server already has changes
  nothing. It keeps the ERASE deletion (`eraseDueWeek`) and NEVER the retention: a closed dossier past its
  destruction week goes even if held, or anyone able to hand an entry back could keep a dossier past the
  promise. It ends on the depositor's next entry (a durable proof, no clock); a held dossier whose
  depositor never returns keeps its erase pending, the conservative side. The case guarded is a lost
  `erase-cancel`, which would otherwise let the sweep delete a kept dossier.
- **The sweep's delete re-checks the state, both weeks and the hold** in the statement itself, so a
  reopen, an extension or a hold landing between the read and the delete deletes nothing (each proved
  by a test that fails without the condition). `state` has a CHECK constraint (four values).
- **Export record matching is by account.** The log names the account of a referent device, and a second
  device of the same account is refused earlier, so an export entry of this account after the point
  where the phone began is this phone's own.
- **Close waits for the document.** The referent's Close button is disabled until the scheme document
  has loaded: a closure never guesses the years.

## What this does not protect against (stated, not solved)

- **A stolen follow-up code.** Whoever holds the code can rotate the depositor key, then file an
  `erase-request` that the real depositor, now locked out, cannot cancel. Nothing in the protocol tells
  the two apart: the code IS the identity of an anonymous depositor (the owner chose to keep nothing on
  the phone, so there is no second factor). The delay is the only brake, and the referents see the
  request in the talk and may write before it falls due.
- **The off-site copies.** An erase reaches the live database; the nightly database backups keep it for
  their own rotation (14 days), and a PDF already exported to a referent's phone stays there until that
  referent deletes it. The privacy policy and the register say so.
