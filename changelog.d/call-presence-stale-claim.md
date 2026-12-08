### Fixed - a call presence whose call has no live room is no longer believed

The sibling-device check cleared nothing and swallowed its failures, so a stale presence kept the "another device is in a call" notice; it now refuses a presence with no room binding, and every refused write is logged ([chat-delivery](docs/wiki/services/chat-delivery.md)).
