### Fixed - a group call answered after everyone left ends, and the last hangup stops the rings still sounding

A member who answers a group call that every other participant already left is told so and the call ends; the last participant's hangup tells members still rung IN THE APP that the room is empty, and their ring stops (a killed app's native ring still runs to its 60 s window unless the caller was last). Behind `group_calls_mode` ([calls](docs/wiki/frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16)).
