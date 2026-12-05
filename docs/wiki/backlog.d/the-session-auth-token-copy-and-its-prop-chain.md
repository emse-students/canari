## The session's access-token copy is stale by construction, and still read

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

`globalSession.authToken` is a copy taken at sign-in and written by `setAuthToken` (login, `promoteOfflineSession`, a salon upload) but never renewed, so it is stale past 15 minutes - the trap behind the sign-out push `HTTP 401` ([sessions](../sessions.md)). `SessionContext.getAuthToken` is gone; the field remains because `routes/+layout.svelte` uses it as the "session established" gate for starting push and the admin counts, and `MainChatPage` passes it as the `authToken` prop to `ChatArea` (and down to `MessageBubble`, `MessageMediaRenderer` and the post cards) and `ConversationMediaPanel`, which use it as a bearer. Replace the gates with `isLoggedIn && userId`, let each consumer call `getToken()` where it needs a bearer, then delete `setAuthToken`, the field and the prop chain, and the `MessagingContext` copy with its test stubs.
