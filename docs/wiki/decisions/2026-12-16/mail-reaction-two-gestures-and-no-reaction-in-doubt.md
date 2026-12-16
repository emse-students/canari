# Mail reactions: two gestures and the undo window, and no reaction when in doubt

Owner, 2026-12-16 (principle 1, your messages are yours; principle 7, simplicity). Design:
[mail-reactions](../../mail-reactions.md).

1. **No confirmation dialog.** Opening the picker and tapping an emoji are the two gestures; the
   existing undo window (`UNDO_SEND_MS`) is the safety net. Nothing is asked before sending.
2. **No reaction when in doubt.** A reaction is a mail to ONE person, so the control is hidden whenever
   the sender may not be a single person. `reactionTarget` (`lib/mail/mailReactionSend.ts`) refuses, each
   with a typed reason and a test: `disallowed` (`X-MS-Reactions: disallow`), `list-mail` (`List-Id`),
   `bulk-precedence` (`Precedence: bulk|list|junk`), `list-unsubscribe`, `list-post`, `auto-submitted`
   (anything but `no`), `reply-to-differs` (a `Reply-To` naming someone other than the sender).
   The headers are requested with the read like `X-MS-Reactions` and `List-Id` (`REQUESTED_HEADERS`).
3. **Not built: a From that the school directory knows as a list or alias.** `MailApi.directory` returns
   only address, name and a source (`directory`, `contact`, `recent`); the autocomplete parser drops
   Zimbra's match type, and a per-message directory call would be a network round trip on every
   thread open. If the directory ever carries a list flag, it joins the refusals above.
