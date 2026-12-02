### Fixed - a group call answered after everyone left ends, and the last hangup stops the rings still sounding

A member who answers a group call that every other participant already left is told so and the call ends; the last participant's hangup tells members still rung in the app that the room is empty, and their ring stops. Behind `group_calls_mode` ([calls](docs/wiki/frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16)).
