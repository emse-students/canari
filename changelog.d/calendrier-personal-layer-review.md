### Fixed - the Calendrier personal layer no longer loses an edit between two tabs, and always reaches a new device

A reload of the layer could cache a stale copy and a later write persist it (two tabs, or a cold start); a failed answer to a new device was never retried; two tabs could enqueue their snapshots out of order. All three are closed, and a flush started by a signed-out session no longer sends ([decision](docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md)).
