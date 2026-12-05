### Fixed - the history replay no longer consumes the frames of a group this device does not hold yet

A replay that ran before a Welcome landed marked every refused frame seen and moved its cursor past
frames the join was about to make readable; it now returns at entry (and walks nothing while the held
set is unknown), the replay the landing fires reads them, and a decrypted row moves the cursor in its
own walk ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md#a-group-this-device-does-not-hold-is-not-walked-2026-12-05)).
