# A mail thread reads top to bottom, the last message open

Owner, 2026-12-10 (principle 7, simplicity). The thread opened newest first, with a "2 messages plus
anciens" pill BETWEEN the newest and the oldest, which made no sense. It is now the order of every
mail app: CHRONOLOGICAL, oldest at the top.

- The first message is one folded line (avatar, sender, snippet, date).
- Two or more read messages between are ONE "N messages" block, a tap opens them as folded lines; a
  single one stays a line of its own.
- The last message is open at the bottom, and so is every unread one. A lone message is open.
- The view opens scrolled to the last message.
- What a message quotes (the `>` lines and their "Le ... a ecrit :" line, "----- Mail original -----"
  blocks, HTML `gmail_quote`, `blockquote`, Outlook's reply header) sits behind a "..." toggle, as the
  composer does. ONE detector (`lib/mail/mailQuote.ts`); it only hides, and never a message that is
  nothing but a quote, nor an answer written between the quoted lines.

This replaces "newest on top" of [the order](../../mail-client.md#the-order-newest-first-in-a-list-oldest-first-in-a-thread-owner-2026-12-05-thread-reversed-2026-12-10).
Layout, pure and tested: `lib/mail/mailThread.ts`. See [mail thread](../../mail-thread.md).
