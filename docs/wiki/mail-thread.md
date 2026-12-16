# The mail thread: layout, own messages, the Inbox order (2026-12-10)

Decisions: [layout](decisions/2026-12-10/a-mail-thread-reads-top-to-bottom.md),
[own messages](decisions/2026-12-10/the-thread-includes-the-account-own-sent-messages.md),
[no bump](decisions/2026-12-10/an-own-message-does-not-bump-the-inbox-thread.md). Transport:
[mail-client-transport](mail-client-transport.md).

Reactions are folded out of the thread into chips: [mail-reactions](mail-reactions.md).

## A - the layout

`threadMessages` (dedupe, folders, order) then `threadLayout` (first folded, a block for two or more
read messages between, the last open with every unread one) in `lib/mail/mailThread.ts`;
`MailThread.svelte` draws it and scrolls to `scrollTargetId` (the last message). Quotes:
`lib/mail/mailQuote.ts`.

## B - the account's own answers in the thread

**Feasibility (read from zm-mailbox, not measured on Partage: no credentials here).** A Zimbra
conversation SPANS FOLDERS, and `GetConvRequest` (what `MailApi.conversation` already sends) returns
every message of it whatever its folder - Sent included - each with its folder id (`l`). So the
transport already offers B for free: NO extra request, NO client threading by `Message-ID` /
`In-Reply-To` / `References`, and the sealed copy only grows by the messages of the thread (one more
per answer). The alternative, an IMAP fetch of Sent and a client threading, would cost one more
search per open, a threading algorithm of our own and a second source of truth, for no gain; it stays
the fallback ONLY if a reading on dev shows Partage leaving a sent answer out of its conversation (the
send carries `origid` and `irt`, so it should join).

**Design.** The client keeps the server's membership and decides what to draw (`threadMessages`):
Trash (3) and Junk (4) are left out; a mail present in Sent AND the Inbox (the account copied itself)
is ONE message, found by its `Message-ID` header, the received copy kept because it carries the unread
state; the order is by date, stable. Input order does not matter, so a copy kept on the device by an
older build (newest first) draws right. Replying to the last message when it is the account's own
works as before (`replyMessage` already handles an own message).

**A sent reply or forward shows in the open thread (1.11.1).** The outbox tells `send_answered` (with the
id of the message replied to or forwarded, `origin`, whatever its `origin.kind`) each time the SERVER
answers a send: the direct path (taken when the outbox cannot queue the send: password not remembered
or key not held), a drain, and a send
held back for the undo window, which is told only when it really leaves, never while "Annuler" can
still take it back. `MailThread` follows it: when `origin` is a message of the thread it reads the
conversation again (`answersThread`, one `GetConvRequest`) through the same `show()` path as a load
(fold report logged, the new message scrolled into view, what the reader had open kept), and draws what
the server returns (no optimistic copy, so no duplicate; `threadMessages` still dedupes by `Message-ID`), opens the new
messages and keeps the copy. No timer, no polling. The Inbox row is not touched: an own message does
not bump it (C).

## C - an own message does not bump the Inbox

A search `inid:"2"` returns a conversation because of ITS messages in the Inbox (so a thread is in the
Inbox only because of received ones), and Zimbra sorts by the newest MATCHING hit. The date the row
shows was the conversation's own `d`; `receivedDate` (`zimbraParse.ts`) now reads the `m` hits the
result carries and takes the newest whose folder is not Sent (5), Drafts (6), Trash (3) or Junk (4) (the same folders the thread leaves out, plus Sent which it keeps), falling back to `d`
when no hit carries a date or all are the account's own (a Sent list keeps its dates). A page is then
stably sorted on that date, so a row cannot sit above a newer one because an own message moved it;
across pages the server's order stands. **Owed on dev:** that the hits carry `l` and a date (`d` or
`sf`) as read from the source; the code falls back to `d`, never throws.

## Drafts, scrolling and the fallback warning

A draft (folder 6) is not in the conversation until it is sent, so the thread leaves it out like Trash and Junk. **Decided 2026-12-16: it stays out, with no "Brouillon" row inside the thread.** A draft is reached from the Drafts folder, where a press reopens it in the composer ([mail-client](mail-client.md#resuming-a-draft-from-the-drafts-folder-2026-12-16)); a reply in progress is the device-kept copy of its composer, which the reply button reopens. The view scrolls to the last message once per thread id: an action (`markRead`, star, archive) updates the thread without moving it. When a conversation result's `m` hits carry no folder and no date at all, the row falls back to the conversation's own `d` and one warning says so (`MAIL`), so a dev reading can tell whether the server gives what the dating needs.
