### Fixed - a group call's last participant says the room is empty to the server, and a participant's second device is proven to replace the first

The last participant to leave an answered group call now sends the `room-empty` ring-end the server already reads, and the client's replacement of a participant's leg is pinned on the relay's real wire (one user id, no `resumed`). Behind `group_calls_mode` ([calls](docs/wiki/frontend/modules/calls.md#a-participants-second-device-replaces-the-first-the-client-half-wp-gc8-2026-12-02)).
