## P3 - The directory contact card has no "Appel" action

target: 1.10.1

The owner asked (2026-12-08) for Message, Appel and Voir le profil on the directory's contact card.
Message and Voir le profil reuse the profile page's own routes
([profiles and access](../profiles-and-access.md)); there is **no person-level call action to
reuse**: a call belongs to a conversation on the chat page (`CallService.startCall(groupId, video)`
in `MainChatPage`), so the card cannot start one without a DM group id and the chat page's wiring.
The button was left out rather than faked.

**What lifts it**: a "start a call with this person" ask the chat page honours the way it honours
`requestDirectConversationWith` (find or create the DM, then ring), with a test that the ask names a
person and never a conversation, and that a blocked or non-DM-able person is refused with a logged
reason. Then the card gains a third aligned button, and this file is deleted.
