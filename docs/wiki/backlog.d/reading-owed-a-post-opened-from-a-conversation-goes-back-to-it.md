## P2 - Reading owed - a post opened from a conversation goes back to that conversation

target: 1.8.6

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
