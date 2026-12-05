## P2 - Reading owed - a post opened from a conversation goes back to that conversation

target: 1.9.1

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Built: the post page's back link is named after the place its arrow returns to (`postBackLabel`,
`backOriginSection`), and the conversation a navigation closed is carried on the history entry it
left and reopened by the Back that returns to it
([section navigation](../frontend/section-navigation.md#a-back-names-and-reopens-the-place-it-returns-to-2026-12-03)).

**What is read** (web on dev and Mi 9T, [evidence](../device-verification.md#the-mi-9t-and-web-readings-of-2026-12-04-187-alpha2-the-call-wait-reads-the-server-epoch-the-back-link-after-a-share)):
a post opened from a conversation reads "Retour à la conversation" and both the link and Back land
IN the conversation, for a conversation opened by a tap (`1.8.7-alpha.1`, web and Mi 9T) and by the
share sheet (`[SELECT] ... from=share`, `1.8.7-alpha.2` after the overlay-key fix: web at 1384 px and
390 px, Mi 9T through the in-app sheet, the link three times and the Android Back key once; no
`no history entry key`, no warning). A cold-opened post link on the web reads "Retour aux
publications" with the arrow going `up`.

**Still owed.** (1) The whole reading on the iPhone 12 (a conversation opened by a tap and by the
share sheet, the link and the swipe-back, the cold-opened link) once TestFlight carries a `1.8.7`
build. (2) A cold-opened post link on the Mi 9T (an intent from another app, or a notification tap,
which keeps its notification-list origin). (3) The same share round trip through Android's SYSTEM
share sheet, the landing being the same code (`landShareOn`) as the in-app sheet that passed.
**The feed-origin label cannot be read by a touch:** no control of a feed card opens the post page
(the comment link expands in place), so "a post opened from the feed" does not exist as a gesture;
the label is the cold-open one.

**Reading 2026-12-04, `1.8.7-alpha.3`, iPhone 12 ([evidence](../device-verification.md#the-iphone-12-and-mi-9t-readings-of-2026-12-04-187-alpha3-the-call-answered-cold-the-back-link-the-dead-app-pushes)):
PASS for the share round trip and the link.** The app was on build `1.8.7 (100800703)` from TestFlight. A feed
post shared into a conversation through the in-app sheet (tile of the DM, the post link staged in the
composer, sent), the card tapped: the page reads "Back to the conversation" (the only back control on it),
and the link landed IN the conversation, composer and the last message on screen, never the list or the
feed. Read twice. **The swipe-back does not exist on iOS** (the arrow IS the Back, as the page above says):
a rightward drag from the screen edge on the post page is the SHELL's section swipe and opens the CanaReels
camera; closing it leaves the same post page reading "Back to posts" (the conversation origin is gone,
and that link then lands on the feed), see [the swipe over a post page](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev) (fixed, read 2026-12-05).
**Still owed:** the cold-opened post link on the iPhone (an https URL of the dev host opens Safari, never the
app, so it needs a production link or a notification tap) and on the Mi 9T, and the Android system share
sheet.
