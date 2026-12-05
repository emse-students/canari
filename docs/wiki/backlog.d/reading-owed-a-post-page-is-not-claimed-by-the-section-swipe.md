## P3 - Reading owed - a rightward edge drag on a post page no longer opens the camera

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Defect read on the iPhone 12, `1.8.7-alpha.3` ([reading](reading-owed-a-post-opened-from-a-conversation-goes-back-to-it.md)):
a post opened from a conversation, dragged rightward from the screen edge (iOS has no back swipe in this
WebView), was taken by the shell's section swipe, opened the CanaReels camera and, closed, read "Back to
posts" with a link to the feed.

Built (decision: the swipe does not claim the page, [section navigation](../frontend/section-navigation.md#the-section-swipe-does-not-claim-a-post-page-2026-12-05)):
`isSwipeNavRoute` refuses `/posts/<id>`, so the gesture never starts there.

**What is read**: on the iPhone 12 (and the Mi 9T), a post opened from a conversation, an edge drag in
both directions on the page: no camera, no tab change, the page still reads "Back to the conversation" and
its link lands in the conversation; the feed (`/posts`) still swipes to the camera and to Communities.
