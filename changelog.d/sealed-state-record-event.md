### Changed - a rename of a sealed name reaches a peer when its record is written

The server now publishes an ids-only `workspace.state.written` event once a sealed state record is confirmed, to the people it is served to, and a device re-reads its opened names on it (one coalesced read, so a burst is never a storm). A rename's own event came before its record, so a peer used to see it only at the next listing ([slice E2](docs/wiki/protocols/sealed-names-slice-e2.md)).
