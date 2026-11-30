## Reading owed - a page opened by a link starts at its top, and a comment notification centres its comment

target: 1.8.4

Built in #4225. On the first `1.8.4` alpha, on both phones: (1) tap a comment notification (a
`?comment=` link): the post opens with THAT comment centred, not at the previous page's offset; (2)
swipe between the main tabs a few times: no tab opens at another tab's offset and nothing jumps after it
is drawn. Passes on both phones.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, dark theme, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): PASS on the Mi 9T, the iPhone 12 owed.** (1) With the feed scrolled 2383 px down, a reply comment's push (`deepLink=fr.emse.canari://post/<id>?comment=<id>`) tapped from the shade opened the post page at its top (title "Fil social", the post card) with the comments sheet open and THAT reply outlined and drawn in the middle of the sheet; the notification left the shade at the tap. A plain `fr.emse.canari://post/<id>` link opened with the feed scrolled 3196 px also started at the top of the page. (2) Five swipes between the main tabs (feed, communities, chat, dashboard and back): each opened at offset 0, none at another tab's offset, nothing jumped after the draw. A side observation, not a defect: the feed was back at offset 0 after the round trip. Entry stays for the iPhone.
