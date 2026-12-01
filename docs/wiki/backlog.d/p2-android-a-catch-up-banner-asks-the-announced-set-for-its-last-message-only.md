## P2 - Android: a catch-up banner asks the announced set for its last message only

target: 1.8.5

Found 2026-12-01 while fixing the morning re-announcement of an unreadable push
([mobile](../frontend/mobile.md#what-the-shade-cannot-remember)). A catch-up flush raises ONE banner
for N messages (`covers`), and the page sends every one of them as `announced` (sender and instant)
- but only iOS reads that list (`claim_message_announcement`); `notify_native_message` drops it, and
the Android builder asks `canari_alerted_messages` for the banner's LAST message alone. A flush whose
last message was already announced while an earlier one was not therefore raises nothing: a loss,
the opposite of the duplicate fixed beside it.

**The fix**: carry `announced` (with each message's `serverAt`, which `AnnouncedMessage` does not
hold yet) across `notify_native_message` to `notifyMessageFromWebSocket`, and have the builder
alert when ANY of them is unannounced and record them all - the rule iOS's `claim_by_page` already
applies. **The test that lifts it**: a JVM case over the decision (one fresh message among N
announced alerts; N announced posts nothing) and the source pin that the command passes the list.
