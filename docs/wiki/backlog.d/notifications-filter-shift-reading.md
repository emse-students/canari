## P3 - Reading owed - the Notifications filter no longer shifts the text, on dev

target: 1.8.6

Built 2026-12-04 after the owner's report ("quand on passe de tout a non lu ca decale le texte"): `NotificationRow` and
`DeviceNoticeRow` always lay out the unread dot's slot (`invisible` when read) so the text column has one width, and
`.page-scroll-wrap` takes `scrollbar-gutter: stable` ONLY on the Notifications page (opt-in `data-scrollbar-gutter-stable`) so the desktop scrollbar appearing on a longer list cannot move the page. Measured in Chrome on dev server with a mixed 16-row list: 1280px, old code text x 373 under Tout, 376 under Non lu (3px); new code 373 in both. At 390px touch the same rows never moved (x 92, width 252 before and after); a read row was 274px wide vs 252 for an unread one, now 252 for both. A spec asserts the slot on a read row. The reading, once, on the first alpha carrying it:

1. On a phone (390px) and on desktop with several read and unread notifications, switch "Tout" to "Non lu" and back:
   PASS when no line of text moves horizontally, whether the list is short or long.

**Read on dev, `1.8.7-alpha.1`, Chrome, 2026-12-04 - PASSED on the web; the phone half stays owed.** A test
account with 47 notifications, 3 of them unread (three fresh comments), the text column's
`getBoundingClientRect()` of every row read under "Tout", then "Non lu", then "Tout" again:

- 1264 px wide (the Notifications page's `.page-scroll-wrap` carries `data-scrollbar-gutter-stable`,
  computed `scrollbar-gutter: stable`): every row, read or unread, `x = 413`, `width = 574`, under both
  filters; no row moved either way, with the long list under "Tout" and three rows under "Non lu".
- 390 px, touch emulation: every row `x = 92`, `width = 252`, read and unread alike, under both
  filters; no row moved.

What remains is the same switch on the Mi 9T and the iPhone 12.
