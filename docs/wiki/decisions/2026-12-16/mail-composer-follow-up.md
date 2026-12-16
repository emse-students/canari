# The mail composer follow-up: open what you attach, send it piece by piece, react once (owner, 2026-12-16)

**Owner, 2026-12-16** (relayed by the coordinator): the attachments of a message being written, and of a reopened
draft, can be opened and downloaded like received ones; a large attachment is sent piece by piece with bounded
memory; a reaction already sent is shown as sent and never sent twice, the mail reopened included, decided by
the durable fact and never by a timer. And, to the question of the two readings that need his school mailbox
(open an attachment received, react to a mail and see it in Outlook): *"Publie, je testerai en prod"*.

## What follows

1. **One viewer, one save path.** `AttachmentViewer` (`mailAttachmentView.svelte.ts`) serves the reader and the
   composer; Android's document-picker path is the same `downloadDecryptedFile`
   ([mail-client](../../mail-client.md#the-attachments-of-a-message-being-written-can-be-opened-and-saved-owner-2026-12-16)).
2. **256 KiB slices, the next read only after the previous one left**; progress from bytes that left; cancelling stops
   between two slices, and what it cannot undo is written down
   ([transport](../../mail-client-transport.md#an-upload-is-sent-slice-by-slice-owner-2026-12-16)). The school's mail server is
   only used as a client: nothing is configured or modified there.
3. **A reaction is recorded when the mailbox answers it, before the owed entry goes**; the picker shows it sent; the outbox and the
   drain refuse a second send ([mail-reactions](../../mail-reactions.md#a-reaction-already-sent-is-shown-as-sent-and-is-never-sent-twice-owner-2026-12-16)).
4. **The two school-mailbox readings are no longer gates.** The `Reading owed` entry for sending a reaction (Outlook and
   Gmail) is deleted; part (c) of the download-picker reading (opening a received mail attachment in the viewer) is
   dropped from that entry. The owner reads both in production after the release; a failure is a pull request. The part
   of that entry that needs only the Mi 9T bench (a picker left open past 90 s) stays.

Charter: principle 2 (the essential is never lost: a failed or cancelled upload says which file was not attached, a
sent reaction is never lost nor doubled), principle 3 (attention: a reaction does not become a second mail), principle 7
(simple: one viewer, one path).
