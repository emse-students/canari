# Email reactions: receiving them as chips, sending them (decided 2026-12-14, owner asked)

Context: [mail-thread](mail-thread.md), [mail-client-transport](mail-client-transport.md). Backlog:
[the entry](backlog.d/mail-client-for-the-school-mailbox.md#p3---mail-reactions-sending-one-and-the-dev-readings-of-receiving-them). Charter: [principes](../principes.md).

**The question (owner, 2026-12-14).** A reply from an Outlook user showed as a full message: a light-blue
box, a thumbs-up, "<name> reacted to your message:", then the "..." quote pill. Does this follow a
protocol, can it be drawn nicely, can the user react too?

## What the formats are (primary sources, and what could NOT be confirmed)

**RFC 9078, "Reaction: Indicating Summary Reaction to a Message" (Standards Track, 2021).** Read from
the RFC text itself (`rfc-editor.org/rfc/rfc9078`):

- A reply MAY carry a part with `Content-Disposition: reaction` (an experimental disposition type).
- That part MUST be `text/plain; charset=utf-8`; its content is ONE line of one or more emoji separated
  by whitespace, ending in CRLF. Each must be a single emoji sequence (Unicode TR51); an invalid candidate
  is dropped alone, an unallocated code point is not an error.
- It names its target with `In-Reply-To` (a message the recipient sent or received). `References` is not
  mentioned.
- The part is the whole body, or the FIRST body part of an outermost multipart.
- Five base emoji are listed and none is required: thumbs up, thumbs down, grinning, frowning, crying.
- The RFC does NOT require a `text/html` fallback or a `multipart/alternative`; a sender that wants
  non-supporting clients to see something adds a text part beside it (its example is a lone reaction body).

**Outlook / Exchange.** From Microsoft's public pages ("Reactions in Microsoft Outlook" on
support.microsoft.com; "Disallow reactions in Outlook" on learn.microsoft.com):

- Reactions work fully only when the reactor and the message's sender both have Exchange Online
  mailboxes (the reaction is then stored on the message as a MAPI property and never travels as a mail).
  Otherwise "the reaction will be sent in the form of a fallback email". That is what the owner saw.
- The only documented header is `x-ms-reactions: disallow` (a sender or a mail flow rule asks that nobody
  react to the message; Exchange Online blocks the attempt). It is the opposite direction: it marks a message
  that CANNOT be reacted to.
- **NOT confirmed: any machine-readable marker on the fallback mail** (header, MIME part, RFC 9078 part).
  Microsoft documents none and no mail sample was read (the repository is public and no real mailbox was
  read). The exact fallback wording is not documented either; "<name> reacted to your message:" is the
  English text the owner reported, and the French line (`a réagi à votre message`) is an assumption to
  confirm on a real fallback. So the Outlook shape is DETECTED BY ITS FIRST LINE, which is a heuristic.
- **NOT confirmed: what Gmail's mail looks like on the wire** (its MIME tree around the reaction part
  beyond what RFC 9078 specifies), and whether Partage hands the part's content through SOAP (below).

## What the client receives

The relay is blind: TLS ends in the client, which speaks Zimbra's JSON SOAP to `partage.emse.fr` itself
(`soapClient.ts`), so no Canari server sees a mail and none can detect a reaction. The client gets what
Zimbra puts in the `GetConvRequest` / `GetMsgRequest` answer, not the raw MIME:

- the part TREE: for each part `ct`, `cd` (the disposition), `filename`, `part`, and `content` for body
  parts (`zimbraParse.ts` `readParts`), and the HTML defanged by Zimbra;
- the `Message-ID` header (`mid`), but NOT `In-Reply-To` unless the request names it: `header: [{ n }]` in
  the request answers `header: [{ n, _content }]` in the message. Read from zm-mailbox's documented SOAP
  shape, NOT yet measured on Partage.

**Owed on dev (reading, with a school-mail account):** that Partage (a) returns `In-Reply-To` for a
conversation read with `header`, (b) returns `cd: "reaction"` for an RFC 9078 part and (c) returns that
part's `content` (a non-body part may come without it). The code is written so that each failure falls
back to today's rendering and logs `reaction: ... shown as a message` (a signal, never a silent path).

## The design, receiving side (built, first PR)

Principle 3 (your attention is not for sale): a reaction is a nod, not a message to open, mark read or
answer. It takes one line, under what it reacts to, never a card in the thread.

- `lib/mail/mailReaction.ts`: `reactionVerdict(message)` reads one of two shapes and says why a message
  that looked like a reaction was NOT folded; `foldReactions(messages)` removes every reaction whose
  target is in the thread, returns the chips by target message id and a report. Both are pure (they run in
  a `$derived`): the report is logged ONCE per conversation load, in `show()`.
- **A message is folded only when nothing else would be lost** (principle 2, the essential is never lost; the
  review of 2026-12-14 found two ways to hide a real mail). It stays a message when: the RFC 9078 part is
  not where the RFC puts it (`placed`: the whole body, or the FIRST part of the outermost multipart); it
  has ANY attachment (inline images included) or an `<img>` in its visible HTML (a pasted screenshot would be
  hidden; no public source says Outlook's fallback embeds its emoji as an image, so an image never folds); its
  visible text (quotes and Outlook's "..." pill removed) is more than the fallback sentence (at most two
  lines, each shaped "<name> reacted ..." / "<name> a reagi ..."); its HTML is large.
- Shape 1, RFC 9078: `reactionPart` (set by `readParts` from a `cd: reaction` part; the part never becomes
  the body) with its parsed emoji line. A part sent without its content has no emoji: shown as a message.
- Shape 2, Outlook fallback: the WHOLE visible body (plain and HTML, each when present) is
  `<emoji>* <name> reacted to your message:` (English, French) and nothing after the colon; the name is a
  name-shaped run (letters, spaces, hyphens, apostrophes, dots; no `, ; : ! ?`, at most 6 words). "FYI, Ana
  reacted to your message: she liked the plan" is a message. Known limit: a line with a name-shaped prefix
  and nothing after the colon still folds. An emoji drawn as an image is NOT folded (see above); the
  generic smile chip stays only for a line that carried no emoji.
- Matching: `In-Reply-To` against the thread's `Message-ID` headers (brackets removed, several ids
  allowed). **No `In-Reply-To`, or a target outside the thread: the message is shown as today.**
- The chip (`MailReactionChips.svelte`, one `<li>` per emoji, who named, "You reacted" in the label of the
  account's own) sits under the target's body in the open message. A COLLAPSED target shows the same
  reactions as a compact emoji run on its folded row (`compact`, phrasing content inside the row's
  button; the label is visually hidden text, since an aria-label on a role-less span is not announced), so a reaction is always drawn somewhere.
- `MailThread.svelte` gets the minimum: one derived (`foldReactions(threadMessages(...))`), the same call
  where the initial layout is computed (so the last open message is the last REAL one, and where the report
  is logged) and one child element per row kind. The visible texts are memoised per message object. The list row's preview ("<name> reacted...") is not touched.

## The design, sending side (built, second PR, 1.11.1)

**Feasibility verdict (2026-12-16): FEASIBLE, through a raw RFC 822 message, not through `mp`.** Read from
zm-mailbox (the open-source server Partage runs), NOT measured on Partage:

- `SendMsgRequest`'s `mp` parts carry only `ct`, `content`, `ci` and `attach`: `ParseMimeMessage` reads
  `A_CONTENT_TYPE`, `E_CONTENT` and `A_CONTENT_ID` and nothing else. There is NO `cd` on send, so a
  `Content-Disposition: reaction` part cannot be built that way.
- The SOAP documentation (`soap.txt`) lists `<m aid="{uploaded-MIME-body-ID}" [origid rt]/>`, and `SendMsg`
  reads `A_ATTACHMENT_ID` and calls `parseUploadedMessage`: the message is then sent as uploaded, headers
  and parts untouched. So the client uploads the finished RFC 822 text through `/service/upload` (the path
  the attachments already use) and sends it by `aid`.
- **Not measured:** what Partage does to such a message (whether it rewrites `From`, adds a `Message-ID`,
  files a copy in Sent, keeps the part order). That is the reading owed (below).

What is built:

- `lib/mail/mailReactionSend.ts`: `reactionTarget(message, self)` says whether a message may be reacted to
  and to whom; `buildReactionMime` builds the message; `reactionMessage` returns an `OutgoingMessage` with a
  `reaction: { emoji, mime }` field. Pure and logged.
- **Shape: ONE flat `multipart/alternative` of three parts, the way Gmail sends it:** the RFC 9078 part
  (`text/plain; charset=utf-8`, `Content-Disposition: reaction`, the emoji and CRLF) FIRST, then a
  `text/plain` fallback ("<me> a réagi avec 👍", the sender's language: the recipient's is unknown) and a
  `text/html` twin. Every part is base64 in 76-column lines, the Subject is RFC 2047 encoded (`Re: <subject>`),
  `In-Reply-To` and `References` name the target, `Message-ID` is `<reaction-{uid}@{domain}>`. This replaces the
  nested shape this page first sketched; the receiving side reads it back (a test folds the built message).
- **Recipients: the target's `From` ONLY** (the first sketch said `Reply-To` else `From`: a reaction must not
  follow a `Reply-To` to someone the sender never named), never reply-all, never a list. Refused, with the
  reason logged: no `Message-ID`, an unsafe `Message-ID` (header injection), the account's own message, no
  sender, `X-MS-Reactions: disallow`, a `List-Id`, and, **no reaction when in doubt** (owner, 2026-12-16,
  [decision](decisions/2026-12-16/mail-reaction-two-gestures-and-no-reaction-in-doubt.md)), a sender that may not be
  one person: `Precedence: bulk|list|junk`, `List-Unsubscribe`, `List-Post`, `Auto-Submitted` other than `no`, a
  `Reply-To` naming someone other than the sender. Each is a typed reason with a test. The headers join
  `REQUESTED_HEADERS` (`zimbraRequests.ts`) and `MailMessage` (`zimbraParse.ts`). **Not checked:** a From the school
  directory knows as a list or alias (the autocomplete answer carries no such flag). **No confirmation dialog:** two
  gestures and the undo window are enough (same decision).
- **Review of 2026-12-16, built:** no reaction to a message that is itself a reaction (`is-reaction`); `References`
  carries the target's own chain (well-formed ids only, last 20) then its `Message-ID`; a long ASCII subject is
  folded at 66 characters, an id never cut; **a double tap is one send**: the `suid` is derived from (target
  Message-ID, emoji) (`reactionSuid`), and `MailOutbox.send` answers `duplicate` while that `suid` is queued or in
  flight (memory set for the gap before the entry is written), so the same emoji can be sent again once delivered or cancelled.
- **The refusals FAIL CLOSED while the headers are unproven (2026-12-17).** An absent header and a header the server did not
  return read the same, so `reactionTarget` refuses everything (`headers-unproven`) until a read of this document has
  SEEN the mailbox return a requested header on some message (a reply carries `In-Reply-To`/`References`):
  `mailHeaderProof.svelte.ts`, set by `messageOf` in `zimbraParse.ts`. Cost: a reaction is offered only after one reply
  (or any message carrying one of the eight requested headers) was read in the session. **The proof is session-wide** (one
  message proves it for every message) **and no reaction is offered until one message proves it**; in memory, so a new document
  proves it again. Tests: `mailReactionSend.test.ts`, `zimbraParse.test.ts`, `MailThread.svelte.test.ts`.
- **Documented limit:** the reaction is sent from the account's main address; send-as identities (an alias the
  original was addressed to) are not offered.
- `mailApi.ts`: `send()` of an `OutgoingMessage` with `reaction` uploads `reaction.eml` as `message/rfc822`,
  then `sendRawMsgRequest` (`m: { aid, origid, rt: 'r' }`).
- UI: `MailReactionPicker.svelte` (the chat's six `QUICK_REACTION_EMOJIS`, one tap, no free picker) in the
  message actions of `MailThread.svelte`, shown only when `reactionTarget(...).ok`; `MailScreen.svelte`
  sends it through `outbox.send(..., { undoWindowMs: UNDO_SEND_MS })`, so the undo pill applies. The chat's
  quick-reaction bar is inline markup in three chat components with no shared picker to reuse, so the mail
  picker reads the same constant, `EmojiText` and `msg_react_*` strings and leaves the chat alone.
- **Cancelling a reaction keeps no draft** (`cancelSend` and `undoSendPill`): there is no composer to give
  back, the pill says "Reaction cancelled". A reaction the server refuses and the user retakes ("Reprendre")
  falls to the composer holding the fallback text: a degraded path, accepted.

### A reaction already sent is shown as sent and is never sent twice (owner, 2026-12-16)

The old rule only stopped a double tap while the reaction was queued or in flight, so the same emoji could be sent
again once delivered, and a reopened mail offered it again. Now **the durable fact decides, never a timer and never
the end of a pending pill**:

- **The ledger** (`mailSentReactions.ts`, `ACCOUNT_KEY.mailSentReactions`): the outbox writes the reaction's `suid` (a
  hash of the target's Message-ID and the emoji: no address, no subject) the moment the mailbox ANSWERS its send, BEFORE
  it removes the owed entry (`MailOutbox.recordAnswered`, in the drain and in a direct send). Capped at 2000, erased
  with the closed mailbox (D8, `mailLocalKeys`).
- **The guards, all on that fact:** `MailOutbox.send` answers `duplicate` with `already: 'sent'` before writing
  anything; the drain drops an owed reaction entry whose `suid` is in the ledger (a kill between the answer and the
  entry's removal) without sending; the thread never offers it (below). `MailScreen.react` tells the reader in a toast
  ("Cette réaction est déjà envoyée" / "déjà en route").
- **The picker** (`MailReactionPicker` `sent`): an emoji already sent on the message is pressed, disabled and labelled "Réaction 👍
  envoyée" (`mail_reaction_sent`). `MailThread.sentEmojis` reads TWO durable facts: the ledger, and the account's OWN chip
  in the folded thread (a reaction sent from another device, or before this device remembered). A pick of a sent emoji
  is ignored and logged even if a stale picker showed it.
- **Not recorded:** a reaction cancelled in its window, refused (held) or uncertain (answer unreadable): none is known
  to have left, so it may be sent. **Residual:** a kill between the server's answer and the ledger write leaves the entry owed;
  (the DIRECT path, used only when nothing can be queued - no remembered password or no device key - has no sealed place to write
  an intent before the send, so there the window exists and Zimbra's suid memory is the only net;) it is replayed under the same `suid`, which Zimbra de-duplicates in memory (last five), and the thread's chip, once the
  Sent copy is read, shows it as sent.
- Tests: `mailOutbox.svelte.test.ts` ("a reaction the mailbox answered is never sent twice", including a restart, a direct
  send, the leftover entry and the not-recorded cases; mutating either guard or the ledger write fails four of them),
  `MailThread.svelte.test.ts` (ledger, own chip, free emoji, nothing sent), `mailLocalData.test.ts`.

**Readings (owner, 2026-12-16: "Publie, je testerai en prod").** What the former `Reading owed` entry settled (Partage lets the
raw message through unchanged; how Outlook and Gmail draw it) is no longer a gate on a
stable: the owner reads it in production after the release. A failure is a pull request, not a note. **The `From` of the raw-message send and how Outlook and Gmail draw the reaction are tested by the owner in production.**

## Principles and refusals

1 Your messages are yours: a reaction is mail the user sends, from their own mailbox; nothing about it
passes a Canari server. 3 Attention: a reaction is folded in the open thread, and **its new-mail notification is not posted** (2026-12-17: the watcher
reads the START of the body in the list read, `isReactionNotice` on the page and `nativeIsReactionFragment` on Android, one table of cases;
a doubtful case notifies as before). The folder's unread badge (the server's) and a conversation's message count still count it.
6 Kindness: no reaction counters, no "seen by" - only the names the mail itself carries. 7 Simple:
one chip shape, the chat's six emoji, no new setting.

### The server's counts stay as they are (owner, 2026-12-27, "Laisser tel quel")

A reaction still counts in the school server's unread badge and in a conversation's message count. **No client-side
correction is built**: the counts belong to the school server (Partage), which Canari never modifies, and a local
correction would disagree with every other mail client on the same mailbox. Reopen only if the owner asks.
