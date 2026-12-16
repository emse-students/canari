# Media cleanup in production: yes, once the dev rehearsal passes (owner, 2026-12-16)

**Decision (owner, 2026-12-16):** the media cleanup may run in production once its dev rehearsal
passes. The lead runs it under four conditions: a backup of the rows, every concerned file
quarantined for 14 days, the exact id list, and an adversarial review. It runs outside the nightly
jobs, one switch at a time, and the lead tells the owner the outcome.

Charter principle 2 (the essential is never lost): quarantine before any deletion
([principes](../../../principes.md)).
