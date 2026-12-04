## P3 - a rightward swipe on a post page opened from a conversation opens the camera and, closed, the page forgets the conversation

target: 1.9.0

Read on the iPhone 12, `1.8.7-alpha.3` ([reading](reading-owed-a-post-opened-from-a-conversation-goes-back-to-it.md)):
a post card opened from a conversation reads "Back to the conversation". A rightward drag from the screen
edge on that page (the gesture a user tries as a back swipe, which iOS has not in this WebView) is taken by
the shell's section swipe and opens the CanaReels camera; closing the camera returns to the same post
page, which now reads "Back to posts" and whose link lands on the feed. Reproduced twice. The camera is
an overlay entry on the history, and the page re-derives its origin from the entry it finds on return
instead of the one it was opened from. To decide: whether an overlay popped back onto a page must restore
the origin the page was opened with ([section navigation](../frontend/section-navigation.md#a-back-names-and-reopens-the-place-it-returns-to-2026-12-03)),
and whether the section swipe should claim a post page at all.
