### Fixed - a stale member name stored on a group is erased from the store, so its warning stops coming back

The erase repaired only the in-memory row; it now also repairs the stored copy that the next page load reads ([wiki](docs/wiki/frontend/modules/chat.md#a-stale-member-name-stored-by-an-older-build-2026-12-08)).
