## P3 - a moderator's own live salon `@tous` bubble draws plain until the page is reloaded

target: 1.10.1

Found 2026-12-11 on dev `1.10.1-alpha.4` while taking the unvouched-`@tous` reading ([verdicts](../device-readings-1-10-1-web-b3.md)). In a community salon a moderator picks `@tous` and sends: the recipient's bubble draws the accent chip at once (`data-mention-everyone` present), but the SENDER's own bubble drew the plain word for at least 15 s, and drew the chip only after the page was reloaded and the salon reopened. In a private group the same send drew the chip on both seats at once.

The chip is drawn only when the server vouched (`everyoneVouched`), so the sender's optimistic row very likely lacks the vouch until the stored row replaces it; the open question is whether the live row is ever refreshed with the server's answer. To fix: find where the sender's local salon row is built and carry the vouch it already knows (the sender holds `channel.moderate`), or re-read it on the server ack; pin it with a test on `ChatMessageGroups.everyone.svelte.test.ts`'s sender path. Mechanism of the vouch: [chat](../frontend/modules/chat.md).
