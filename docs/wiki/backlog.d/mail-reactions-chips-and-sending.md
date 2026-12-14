## P3 - Mail reactions: sending one, and the dev readings of receiving them

target: 1.10.3

Owner asked 2026-12-14. The design is [mail-reactions](../mail-reactions.md) (formats, what the client
receives, both sides). **Slice 1 is built** (receiving: RFC 9078 and the Outlook fallback folded into
chips under the message they target, `In-Reply-To` read through `header` in the read request). What is
left, in order:

1. **Readings on dev with a school-mail account** (what the wiki lists as owed): Partage returns
   `In-Reply-To` for a `header` read, `cd: reaction` for an RFC 9078 part, and its content; the French
   Outlook fallback wording. Until then every failure shows the message as today and logs it.
2. **Feasibility:** can `SendMsgRequest` carry a part with `Content-Disposition: reaction`? (if not: raw
   RFC 822 through the upload servlet, or the plain fallback only.)
3. **Slice 2, sending:** a reaction button with the chat's six emoji, the multipart described in the
   design, target-only recipients, absent on `x-ms-reactions: disallow` and list mail, through the
   existing send path and its undo window; strings through Paraglide.
4. No new-mail notification (and no list-row count) for a reaction: today both still treat it as a new
   mail. (The chip on a collapsed message line is built: a compact emoji run on the folded row.)

Delete this file when slice 2 and the readings are done.
