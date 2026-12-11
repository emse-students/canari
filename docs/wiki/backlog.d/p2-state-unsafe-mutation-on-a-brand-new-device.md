## P2 - 19 `state_unsafe_mutation` exceptions on a brand-new device

target: 1.10.1

Seen on HEAL-NEW-0 (dev, 2026-12-10, build 6e679c50a): 19 `https://svelte.dev/e/state_unsafe_mutation`
exceptions right after registration, the stack ending in a `delete` on a reactive map or set that is
mutated inside a `$derived` or a template expression. Not reproduced from a static read: the source is
still unknown.

Ruled out by reading (2026-12-10, plain Map plus a revision counter already, or the write is in an effect
or a handler): `conversationNicknames`, `pinStore`, `noHolder`, `newPersonAsk`, `salonUnread`,
`typingStore`, `seenHelps`, `memberOrder`, `displayNames`, `useMessaging.forgetDraftsOfLeft`,
`conversationEndingsWatch`, `displayName`, `recovery.cancelReAdd`, `reelPosters`, `coversScreen`,
`JoinRequestRow`, `mailStore.leftRows`. Left to read: callers of `seedUserDisplayName` (the
`peerNameDirectory` SvelteMap `names` is deleted and set by `notePeerName`), `sessionAuth.announceGroupReady`,
`editSession.unregister`, `useMessaging.setDraft`.

Next step: run the HEAL-NEW row against a dev build (non-minified stack) and read the first frame, then
move the delete into an effect or a handler with a test that throws before the fix.
