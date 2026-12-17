### Fixed - a group call's ring stops when the last two participants hang up together

Each read the other as still seated, so neither said the room was empty and every member still
ringing (CallKit, the full-screen ring, the in-app ring) ran to the end of its window. The call
relay now states the empty room itself
([calls](docs/wiki/frontend/modules/calls.md#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)).
