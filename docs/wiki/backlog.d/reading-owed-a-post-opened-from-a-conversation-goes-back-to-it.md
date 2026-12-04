## P2 - Reading owed - a post opened from a conversation goes back to that conversation

target: 1.8.6

Built: the post page's back link is named after the place its arrow returns to (`postBackLabel`,
`backOriginSection`), and the conversation a navigation closed is carried on the history entry it
left and reopened by the Back that returns to it
([section navigation](../frontend/section-navigation.md#a-back-names-and-reopens-the-place-it-returns-to-2026-12-03)).

The reading that closes it, on the Mi 9T and the iPhone 12: open a shared post from a conversation,
read "Retour à la conversation", tap it (and, separately, the Android Back): the conversation is on
screen, not the list. Then open a post from the feed (label "Retour aux publications") and cold-open
a post link (same label).

**2026-12-04, `1.8.7-alpha.1` (Mi 9T), the conversation half PASSES** ([evidence](../device-verification.md#the-mi-9t-readings-of-2026-12-04-187-alpha1-the-share-round-trip-the-back-link-the-notifications-filter-an-unnamed-group-and-a-call-answered-from-the-ring)): a post link shared into the notes conversation opened from its card shows "Retour a la conversation"; the back link and the Android Back key both returned INTO the conversation (card and composer on screen). **Still owed:** the feed-origin label ("Retour aux publications": the feed card gave no target to a DOM click, so it needs a real touch on the card's body or date), the cold-opened link, and the whole reading on the iPhone 12 (TestFlight had no `1.8.7-alpha.1` build).

**2026-12-04, web on dev `1.8.7-alpha.1`, the share-opened conversation FAILED, fixed in the next alpha.** Opened by the share sheet (`[SELECT] ... from=share`), a post opened from the thread read "Retour a la conversation" but Back landed on an empty `/chat` (`no history entry key`, then the ghost-entry walk). Cause: the landing selects as soon as `page` names the route, which opens the thread's overlay (`pushState`, no SvelteKit metadata) BEFORE `afterNavigate` reads `history.state`, so the arrival registered no entry key. Fix: an overlay's state carries the router entry under it (`OVERLAY_ENTRY_KEY`, read by `entryKeyOf`), so every cause of `[SELECT]` arrives with a key; tested as a table over `SelectionCause`. The reading stays owed on the next alpha: the share-opened path on web and both phones, besides the items above.
