## Reading owed - a page opened by a link starts at its top, and a comment notification centres its comment

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built in #4225. On the first `1.8.4` alpha, on both phones: (1) tap a comment notification (a
`?comment=` link): the post opens with THAT comment centred, not at the previous page's offset; (2)
swipe between the main tabs a few times: no tab opens at another tab's offset and nothing jumps after it
is drawn. Passes on both phones.

**Read on the iPhone 12, `1.8.4-alpha.6` (2026-11-30), a post of the bench account commented by another account: (1) PASSES in what it can show.** The comment's notification, tapped from the lock screen (touch and hold, then tap the card) and from the app's notification page, opened the post's page at its TOP (the title, then the post's whole text) with the comments sheet over it, showing that comment highlighted and in view, in a sheet of ten comments sorted "Recent". The sort put the new comment first, so "centred rather than at the previous page's offset" is not separable here: a read with the comment in the middle of the order (the "Oldest" sort) is still owed. **(2)** a few horizontal swipes between the feed tabs: the list was at its top after each switch that took (one clear sample read); the full "a few times" on both phones is still owed, and the Mi 9T half.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, dark theme, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): PASS on the Mi 9T, the iPhone 12 owed.** (1) With the feed scrolled 2383 px down, a reply comment's push (`deepLink=fr.emse.canari://post/<id>?comment=<id>`) tapped from the shade opened the post page at its top (title "Fil social", the post card) with the comments sheet open and THAT reply outlined and drawn in the middle of the sheet; the notification left the shade at the tap. A plain `fr.emse.canari://post/<id>` link opened with the feed scrolled 3196 px also started at the top of the page. (2) Five swipes between the main tabs (feed, communities, chat, dashboard and back): each opened at offset 0, none at another tab's offset, nothing jumped after the draw. A side observation, not a defect: the feed was back at offset 0 after the round trip. Entry stays for the iPhone.
