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

## The design, sending side (NOT built: the backlog entry carries it)

- A reaction button on a message offers the app's chat reactions, `QUICK_REACTION_EMOJIS` in
  `lib/utils/chat/messageActions.ts` (heart, laughing, surprised, sad, thumbs up, angry): one tap, no free
  picker in the first version. Only thumbs up is in RFC 9078's base vocabulary; the RFC allows any emoji.
- It sends a message with `In-Reply-To` and `References` naming the target, subject `Re: <subject>`, ONE
  multipart whose FIRST part is the RFC 9078 part (`text/plain; charset=utf-8`, `Content-Disposition:
  reaction`, the emoji and CRLF: the RFC places it first), followed by a `multipart/alternative` holding a
  `text/plain` fallback "<me> a reagi avec 👍" (the sender's language: the recipient's is unknown) and a
  `text/html` twin. Clients that read the part show the reaction, others read the text. The receiving
  side folds this shape back (placed first, nothing but the fallback sentence).
- Recipients: the target's `Reply-To` else `From` ONLY, never reply-all, never a list address (an Outlook
  reaction to a list reached every member as a reply-all, reported anecdotally: a reaction is not worth
  that), and the button is absent on a message carrying `x-ms-reactions: disallow` (the header joins
  `REQUESTED_HEADERS`) or a `List-Id`.
- It goes through the existing send path and its undo window (a mis-tap on an emoji is the most likely
  mistake of all; the pill's wording is reused, not edited here).
- **Feasibility to settle first:** whether `SendMsgRequest` can carry a part with a custom
  `Content-Disposition`. `zimbraRequests.ts` builds parts as `{ ct, content }`; whether Zimbra's `mp` accepts
  a `cd` attribute is NOT confirmed. If it does not, the options are a raw RFC 822 sent through the upload
  servlet, or a reaction sent as the plain fallback only (still readable, not machine-readable).
  This is why the send side is a second slice and waits for the check.

## Principles and refusals

1 Your messages are yours: a reaction is mail the user sends, from their own mailbox; nothing about it
passes a Canari server. 3 Attention: a reaction is folded in the open thread, but the list row's count and the
new-mail notification STILL count it as an ordinary new mail until backlog item 4 (follow-up, not built).
6 Kindness: no reaction counters, no "seen by" - only the names the mail itself carries. 7 Simple:
one chip shape, the chat's six emoji, no new setting.
