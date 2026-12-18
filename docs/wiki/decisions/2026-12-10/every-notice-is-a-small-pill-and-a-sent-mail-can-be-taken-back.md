# Every in-app notice is a small pill, and a sent mail can be taken back for five seconds (owner, 2026-12-10)

The toast was far too big. It is now ONE small dark pill, and the mail composer gains "Envoye · Annuler". Principle 3 of [principes](../../../principes.md) (your attention is not for sale: a notice takes the least room and time it can) and principle 1 (your messages are yours: a mail may be taken back before it leaves) decide it.

## The pill

- Small, dark, rounded to the full pill radius, centred just ABOVE the bottom bar (above the safe area and the keyboard on a phone; bottom centre on a desktop). Short text, no icon, no close cross.
- A notice stays ~1.5 s then fades. An ERROR stays until a tap or ~5 s and may carry ONE action ("Reessayer"). A PINNED error (a revoked device, with "Recharger") stays until its action.
- Never more than one pill: a new one replaces the old. A pinned error is replaced only by another pinned one; a plain notice arriving meanwhile is dropped (and logged). A pill carrying an action (the Undo of a sent mail) is HELD for its stay: a notice arriving meanwhile waits in one slot behind it (an error outranks a plain notice) and shows when it ends, so the second of a decision is never taken and nothing important is lost. A gesture with several errors says them as ONE pill (`showErrors`), principle 2.
- `prefers-reduced-motion` removes the movement and the fade. A notice is `role="status"` in a polite live region, an error `role="alert"` in an assertive one.
- ONE place: `stores/toast.svelte.ts` (the API, `showToast(message, 'info' | 'error', { durationMs?, action?, pinned? })`) and `components/ui/ToastContainer.svelte`. The `'warning'` type, the positional duration, `onClose`, `dismissible` and `showPinnedToast` are gone; every caller (327 call sites) was migrated, a warning is an error.

## The audit of success notices

A success notice that only repeats what the screen already shows is noise. One was dropped: the "block done" notice of `BlockSheet` (the sheet closes and the list changes). Every other info notice was KEPT because it confirms an effect nothing else shows or an irreversible action (a copy, a sent report, an emptied trash, a deletion) or states pending work (`ecosystem_site_opening`).

## Undo send (mail only)

"Envoyer" writes the message to the durable outbox (D16 of [mail-client](../../mail-client.md)) with a NOT-BEFORE time of now + 5 s and attempts nothing. The pill says "Envoye" with "Annuler". The mail leaves at the first drain after the time, so a kill or a background during the window still sends it at the next run, exactly once (the suid is unchanged). "Annuler" runs under the same Web Lock as the drain and acts only while the entry is still there, never attempted and inside its window, and turns it into a DEVICE DRAFT (written first, the entry cleared after) so a take-back never deletes the mail, whatever happens to the screen or the app; the composer reopens from it with the content and the attachments. Past the window the pill says it is too late. The decision is made from the durable entry alone, so a mail is never both cancelled and sent, never neither. No clock decides anything: the timer only wakes the drain, whose triggers (session ready, return on screen, proven reconnect, every enqueue) are unchanged.

## Update 2026-12-17: the stay follows the text, and the pill is no longer near-black

Owner: the pill gone in 1.5 s left no time to read. A notice now stays at least 3 s (`NOTICE_MS`), or
1 s plus 300 ms per word when the text is longer, never past 10 s (`noticeStayMs`); an error keeps its
5 s floor. The countdown stops while the pointer is over the pill or it has the focus
(`pauseToast`/`resumeToast`) and resumes with what was left, at least 1 s. Explicit `durationMs`
callers (8 s, 8 s, 10 s) were reviewed and kept. The pill is drawn on `surface-elevated` with
`text-main` and the neutral border, readable in light and dark. Still ONE pill, no stack.
