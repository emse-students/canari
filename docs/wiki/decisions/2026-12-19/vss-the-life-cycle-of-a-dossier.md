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
   nothing left to stop; the person's means then is the erase.
6. **A reopened dossier is taken in charge by the referent who reopens it.** A take-charge may be handed
   over to another referent; a referent cannot take charge of a dossier they already hold.
7. **Retention is bounded 1 to 30 years, the erase delay 1 to 365 days**, in the signed document and in
   the close entry; out of bounds, the document is refused before it is signed and an entry is void
   (`Payload`). An extension can only raise the number.
8. **Deadlines are rounded later.** Weeks are Mondays: the destruction week is the first Monday on or
   after the end of the closure week plus N calendar years, the erase-due week the first Monday on or
   after the end of the request week plus the delay. The server never destroys earlier than a person was
   told.
9. **The server's dates only draw a date.** The state and the closure years come from the signed log; the
   years of a `close` come from the app (read from the document), and the core cannot verify them against
   it. A server serving a false week could misdraw a date, never make a phone write or erase.
10. **The sweep deletes by allowlist** (`deletableIn`: erase due, or closed and destruction week past),
    re-judges every candidate in the statement that deletes it, and isolates each dossier. Its errors are
    logged by code only: no line names a dossier, a scheme or a path.
11. **The reminder is a signal, not a clock for the data**: one neutral push to the root, two weeks after
    the opening of a dossier still `received`, once, whatever the retries (`reminded` is set in the same
    transaction).
12. **New entry types under the same label.** No `v2`: an older build answers `update-required` to a
    type it does not know. The notes log refuses the life cycle types.
13. **The export PDF names no scheme, date or dossier** (file `export.pdf`) and lists attachments as not
    included; the file is saved in clear in the downloads of the referent's phone, which the screen says.
