### Fixed - a CanaQuiz answer is one database statement

An answer held a pooled connection for eight round trips, so a room answering at once queued on the pool of 10, not on a lock. It is now one call (`canaquiz_record_answer`, migration 275: fence, checks and insert together) judged from a per-game cache, one round trip per answer ([cost model](docs/wiki/frontend/modules/canaquiz-load-run.md)).
