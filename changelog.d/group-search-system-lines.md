### Fixed - searching inside a group no longer counts "X a ajouté Y" lines as hits

The in-conversation search of a group filtered stored rows on deletion only, so membership lines matched "ajouté" or "retiré". One predicate, `isSearchHit`, now serves every in-thread search ([chat](docs/wiki/frontend/modules/chat.md#in-thread-search-never-returns-a-system-line-2026-12-10)).
