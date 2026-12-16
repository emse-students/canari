## P3 - Reading owed - sending a mail reaction, read in Outlook and Gmail

target: 1.11.0

reading-bucket: C
reading-when: next-alpha
reading-procedure: On dev, signed in with a school-mail test account A, open a thread whose last message came from a second account B (an Outlook mailbox, then a Gmail one, each reached through a message B sent to A); tap the reaction button on B's message, pick thumbs up, let the undo window pass. PASS = the pill says the mail was sent, A's Sent folder holds one message, From is A's own address, and B sees the reaction: Gmail shows a reaction under the original, Outlook shows the fallback line "<name> a réagi avec" (or its own chip); the SAME message opened in Canari on B's side (if B is a Canari account) folds into a chip. Then cancel one during the window: nothing is sent and no composer opens. Also check the button is absent on a message with a List-Id and on one sent by A, and tap one emoji twice fast: ONE mail leaves. FIRST, on a thread read from a mailing list and a newsletter (test accounts subscribed), confirm in the console log or a read that Partage RETURNS List-Id, Precedence, List-Unsubscribe, List-Post and Auto-Submitted (and References) for the message: the refusals fail open when a header is omitted.

_2026-12-16: filed with the send slice, see [mail-reactions](../mail-reactions.md#the-design-sending-side-built-second-pr-1111)._

The raw-message route (upload, then send by `aid`) is read from zm-mailbox, not measured on Partage: whether
it rewrites `From`, adds a `Message-ID`, files a Sent copy and keeps the RFC 9078 part first is what this
reading settles, along with how Outlook and Gmail draw a flat `multipart/alternative` reaction. Use
test accounts only, never a real person's mailbox. A failure is a pull request, not a note.
