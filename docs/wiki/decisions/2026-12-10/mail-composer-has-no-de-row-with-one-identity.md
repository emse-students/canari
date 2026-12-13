# The mail composer shows no "De" row while the account has one sending address

Owner, 2026-12-10. Charter principle 7 (simplicity): a row that shows one fixed value and cannot be
changed is noise on a phone-sized screen.

**What.** `MailCompose.svelte` drops the "De" row when the account has none or one sending identity
(today: always). The sent mail's From header is unchanged: it is still the mailbox address (`from`).

**The capability is kept, behind a condition.** With more than one identity (the `senders` prop of the
composer), the row returns as selectable chips drawn exactly like the recipient chips (avatar and
"Prenom NOM"); a pick is reported through `onFromChange`. Nothing sends as another identity yet:
wiring the pick into the send is the work of the day a second identity exists.

Applied in [mail-client-transport](../../mail-client-transport.md#markdown-and-typeface-in-the-composer-2026-12-10);
tested in `MailCompose.svelte.test.ts` (one identity: no row; two: chip row).
