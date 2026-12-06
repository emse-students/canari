### Fixed - a queued message follows its conversation when a DM is re-keyed or removed

A message queued for a DM whose group was replaced by a Welcome now moves to the new group with the conversation, by the leader tab alone and from a per-group durable record the next flush redoes if the move failed (no wait on the send lane, the reel take's sends and the native mirror included), and a removed conversation withdraws its queued messages, on SQLite and on the web, instead of asking for its re-add for ever ([chat](docs/wiki/frontend/modules/chat.md#outbox-outbound-delivery)).
