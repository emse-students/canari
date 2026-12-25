### Fixed - a new device gets its own "Mes notes" conversation

A fresh device (after a revocation wipe, or any new device) never showed the account's own "Mes notes": it waited for a row before asking its other device, and the row waited for the answer. A pending row is now drawn from the server's label and a roster of this account alone ([entry](docs/wiki/backlog.d/fresh-device-reconciles-for-unentitled-frames.md)).
