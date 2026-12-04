## Reading owed - an answered call's own-group pull ends at its listing (1.8.6)

target: 1.8.6

Built and tested in vitest, never run on a device ([calls](../frontend/modules/calls.md#the-pull-the-wait-asks-ends-at-its-listing-186-2026-12-03); sibling of [the 1.8.4 reading](p2-an-answer-on-the-call-ring-waits-for-every-conversation-before-the-screen-and-the-join.md)). `pullForGroup` used to resolve at the end of the whole mailbox's drain; it now resolves when the pull's listing lands. Read on a pre-release carrying it, on the bench phones, in the same setup as the 1.8.4 reading but with the call group BEHIND the server (a commit the push did not carry): the log line `a pull is asked for it` is followed by the wait's `current (epoch-reached)` BEFORE `[QUEUE] Drain complete`, never after.
