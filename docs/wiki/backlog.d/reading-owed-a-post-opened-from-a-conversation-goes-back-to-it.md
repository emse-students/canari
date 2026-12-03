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
