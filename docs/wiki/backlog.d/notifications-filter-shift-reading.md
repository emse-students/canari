## P3 - Reading owed - the Notifications filter no longer shifts the text, on dev

target: 1.8.6

Built 2026-12-04 after the owner's report ("quand on passe de tout a non lu ca decale le texte"): `NotificationRow` and
`DeviceNoticeRow` always lay out the unread dot's slot (`invisible` when read) so the text column has one width, and
`.page-scroll-wrap` takes `scrollbar-gutter: stable` so the desktop scrollbar appearing on a longer list cannot move
the page. A spec asserts the slot on a read row. The reading, once, on the first alpha carrying it:

1. On a phone (390px) and on desktop with several read and unread notifications, switch "Tout" to "Non lu" and back:
   PASS when no line of text moves horizontally, whether the list is short or long.
