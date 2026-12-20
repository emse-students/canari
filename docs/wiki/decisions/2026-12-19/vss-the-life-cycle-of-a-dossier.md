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

- **A referent phone forgets what the server erased.** One Rust command deletes the log and the notes of
  ONE dossier named by id (never a glob), run when the server answers 404 for it; a second removes the
  held dossiers of a scheme that its list no longer names (a held log is judged that scheme's by
  replaying it under the chain held, so another scheme's files are never touched and a doubt keeps the
  file). Only an ANSWER destroys: a transport failure or a 5xx deletes nothing. A server restored from a
  backup that lost a whole dossier cannot get it back from a phone either way (the hand-back needs the row).
- **The depositor's gestures never depend on a referent document.** The numbers of the form a report is
  filed under (retention, erase delay) are read ONCE at deposit and kept on the dossier's row; a deposit
  under a form the scheme never published is refused (`form`). Erase, withdrawal and closure read the
  row, so a backup that lost the document cannot block them. Only a dossier filed before migration 237
  has no numbers on its row and reads them from its filed form, as before.
- **A restore holds the dossier.** A referent handing entries back marks the dossier `held`; the sweep
  never deletes a held dossier, and the depositor's next entry clears the hold. Durable state, no clock,
  on the conservative side: a held dossier whose depositor never returns is kept, never deleted. The
  case guarded is a lost `erase-cancel`, which would otherwise let the sweep delete a kept dossier.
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
