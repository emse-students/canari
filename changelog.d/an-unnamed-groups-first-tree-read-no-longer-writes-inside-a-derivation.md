### Fixed - a new device no longer throws `state_unsafe_mutation` when it first draws an unnamed group

The first read of a group's member tree was started from the `$derived` that draws the group label, and for a group a brand-new device does not hold yet it cleared a reactive map entry before its first await, which Svelte refuses (19 exceptions on a new device). The read is now queued a microtask after the draw ([chat](docs/wiki/frontend/modules/chat.md#one-new-discussion-panel)).
