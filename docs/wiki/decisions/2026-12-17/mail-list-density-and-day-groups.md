# The mail list: day headings, a preview length setting, a reaction makes no banner, thumbnails on chips (2026-12-17)

What the design benchmark of the Mail tab (Gmail, Apple Mail, Outlook mobile, Spark, Material 3) still asked
and could be built and proven without a real mailbox. Mechanism: [mail-client](../../mail-client.md#the-design-pass-2026-12-08),
[mail-reactions](../../mail-reactions.md). All four are reversible, so the recommended option was taken.

**Day headings (Material 3, Outlook "Today / Yesterday").** A sticky heading opens each run of one group:
Aujourd'hui, Hier, Cette semaine (the days `mailListDate` writes as a weekday), Ce mois-ci, Plus ancien
(`mailDayGroup`), only when the list runs newest first (`newestFirst`: a list that does not has no headings rather than a false one). The row KEEPS its own date: the benchmark replaces it, but a row read alone (a search result,
a forwarded screenshot) would lose the day, and a date is the one fact a mail owes (charter 2, the essential is
never lost). A date in the future (a clock ahead) is "today", never a heading the reader cannot place.

**Preview length (Apple Mail 1-5 lines, Outlook compact).** Settings > Preferences, "Longueur de l'aperçu": one,
two or three lines for the subject and the start of the body, per device and account (`localStorage`, like the
swipe and Gravatar switches: no mail preference syncs, and the school mailbox is never written for a display
choice, charter 7). One line is the row as it was and the default; an unreadable value reads as the default.
Three lines, not five: a Discussions-sized row is the app's own rhythm, and past three the list stops being a list.

**A reaction makes no banner (charter 3, your attention is not for sale).** The watcher drops a new mail from
what it notifies when the START of its body (the fragment of the list read, never a body fetch) is a reaction
sentence: Outlook's "<name> reacted to your message:", Gmail's "<name> reacted via Gmail" or Canari's own "<name> a
réagi avec <emoji>", the name name-shaped and at most six words, only emoji and blanks before it (a quoted or forwarded `>` or a digit notifies), and after it at most one final punctuation mark, then the end or a quote marker (`>`, "..."). Prose after the sentence ("X reacted via Gmail. Aussi, la réunion est annulée") is a mail, and so is a fragment the server cut: a doubtful case notifies. The blank class is spelled out on both sides (NBSP included), since Java's `\s` is ASCII only. The cursor
moves past it as for any mail, so it is never reconsidered, and the mail stays in the list, unread. **A false
negative notifies as today; a false positive costs one banner for a mail that is still there**: "Ana reacted to
your message: she liked the plan" and "FYI, Ana reacted ..." are mails. The page (`isReactionNotice`) and the
Android native watcher (`nativeIsReactionFragment`) hold the SAME rules and the same table of cases. **Not
changed:** the folder's unread count is the server's, and a reaction still counts in a conversation's message
count; the thread folds it (`mailReaction.ts`).

**A thumbnail on a picture chip of the composer (Gmail, Outlook, Apple Mail).** A PNG, JPEG, WebP or GIF of at most
8 MB whose bytes the composer holds draws a 40 px thumbnail from an object URL (revoked with the chip); an SVG
is a document and never drawn; a file of a reopened draft not fetched yet keeps its bare chip, since drawing it
would download it. A picture that does not decode falls back to the bare chip, said in the log.

## Not built, and why

- **Search in the header (Gmail).** It moves the search field out of `MailList` into the screen's header, i.e. a
  move of the search state between `MailList` and the shared header, with the `/` shortcut, the guided-help anchor and
  their tests: not a contained change once the two pull requests (corners, raw controls) had merged, and the look wants a phone.
- **Collapsing the signature in the reader.** A signature has no marker the quote detector can trust (a plain
  "-- " line is not used by every client, and a mail whose text ends with a contact line is the content);
  hiding it risks hiding the answer (charter 2). Gmail itself collapses quotes only. The quote is already behind
  "...", the recipient list already expands on a tap.
- **Snooze and "unsubscribe" (Spark, Gmail).** Server-side work on a school mailbox the app must not change beyond
  what the reader asks.
- **The sender's face on the phones' and the desktop's new-mail notification.** See the backlog entry: it needs a
  sealed address-to-member map the native watcher reads (a durable-rule native cache) and a face file read by the
  notification builder, none of which can be compiled or seen here.

## What the owner looks at in production (plain words)

1. **The list.** Open the Mail tab on the phone and the computer: a grey heading "Aujourd'hui", then "Hier",
   "Cette semaine", "Ce mois-ci", "Plus ancien" stays at the top while you scroll its mails; a search shows
   the same headings; a day with no mail has no heading.
2. **Preview length.** Settings > Preferences, "Longueur de l'aperçu": pick "Trois lignes", go back to the list:
   each mail shows up to three lines of subject and start of body, rows a little taller; "Une ligne" is the old list.
3. **A reaction raises no banner.** Have someone react to a mail of yours from Outlook (not on the school's
   Exchange) and from Gmail, app in the background: no banner, no sound, the reaction mail is still in the inbox,
   unread. A normal mail sent a minute later DOES raise its banner. Also read what Outlook's French wording
   really is: if a banner still appears, note the first words of the mail (without names) - the rule
   reads the start of the body.
4. **A thumbnail.** Write a mail, attach a photo: a small square preview shows on its chip, with the name and
   the size; a PDF keeps its plain chip; remove the photo, the chip goes.
