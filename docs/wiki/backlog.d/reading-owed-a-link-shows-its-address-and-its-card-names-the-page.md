## P3 - Reading owed - A link shows its address, an in-app link's card names the page

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: dev web or the Mi 9T signed in on dev, a chat holding a canari host `/bookings` link and a long external URL
reading-procedure: Open the chat. PASS = the link text is the shortened address (`canari.emse.fr/bookings`, the long URL faded at its end, no ellipsis), the in-app card is titled "Reservations" with subtitle "Ouvrir dans Canari", and long-press or the accessibility label gives the full URL; a link to a post the reader cannot see shows "Lien".

Built (2026-12-13): [decision](../decisions/2026-12-13/a-link-shows-where-it-goes.md). Delete this entry once the reading passes.

Read 2026-12-14 on `1.10.2-alpha.5` ([device-verification](../device-verification.md#the-readings-of-2026-12-14-1102-alpha5-a-link-shows-its-address-a-large-video-is-compressed-before-it-is-queued)): the shortened address and the in-app card PASSED; only the "Lien" fallback for a target the reader cannot see is still owed (it needs a link to a post or page returning 403 or 404 for the reader).
