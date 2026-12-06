### Fixed - a queued message follows its conversation when a DM is re-keyed or removed

A message queued for a DM whose group was replaced by a Welcome now moves to the new group with the conversation, and a removed conversation withdraws its queued messages instead of asking for its re-add for ever ([chat](docs/wiki/frontend/modules/chat.md#outbox-outbound-delivery)).
