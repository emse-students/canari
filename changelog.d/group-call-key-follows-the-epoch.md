### Fixed - a group call's media key follows the group's epoch

A member admitted during a group call now hears it, and a member removed from it no longer holds the key new frames are sealed under: every participant derives the key again at each MLS epoch move, frames name their key in the IV, and the old key is dropped by the first frame under the new one ([calls](docs/wiki/frontend/modules/calls.md#the-call-key-follows-the-groups-epoch-2026-12-10)).
