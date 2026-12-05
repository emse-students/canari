## The owner's decisions of 2026-12-05: cutting 1.9.0 to a weekly size, the media gap, the stale drafts, the focus

Recorded so no question answered here is asked again. Charter principle 2, *the essential is never
lost* ([principes](../../principes.md)), orders the focus (message reliability first); principle 8,
durability, is what the media decision answers to.

1. **`1.9.0` is re-tiered ("Repartir").** It held 283 entries (9 P1, 137 P2, 64 P3, 54 readings owed)
   against a rhythm of one stable a week. It KEEPS every P1, every reading owed, the entries with no
   severity, and 16 P2 entries about message reliability (MLS, sync, history, admission, conversation
   state), including the three agents were about to work on
   ([the media gap](../backlog.d/p2-media-service-and-call-service-have-a-gap-on-each-release.md),
   [the cold-start ratchet re-accusation](../backlog.d/p2-a-cold-start-re-accuses-frames-it-already-read-because-the-ratchet-advance.md),
   [the snapshot version](../backlog.d/p2-the-mls-snapshot-version-is-a-per-document-counter-compared-across-documents.md)).
   The other P2 split between `1.9.1` and `1.9.2` (reliability and the oldest first, balanced counting
   what each already held); every P3 of `1.9.0` goes to `1.10.0`. Each moved entry carries a dated line
   under its `target:`. The log is in [the roadmap](../roadmap.md#log-of-replannings-and-milestones).
2. **The media-service gap is closed by Postgres, not by a single-writer handover** (option A,
   several pull requests). The media index, the upload sessions and the live segments move from
   files and memory to Postgres so that two versions of media-service run at once and a release
   drains the old one like every other service.
3. **The lead takes over the five stale draft pull requests** #4125, #4179, #4265, #4289 and #4323
   and finishes them.
4. **After the P1s, the agents focus on message reliability**: the MLS and sync P2 entries first.
5. **The RENATER per-IP limits precondition is DROPPED.** The owner: *"on testera et on verra bien"*.
   `MAIL_RELAY_ENABLED` in production no longer waits on a request to RENATER or the school's IT. What
   stays is watching the relay once it is on, through its per-account caps and its typed closes
   ([mail-client](../mail-client.md)). The precondition entry is deleted; what now gates the
   production flip is the mail readings and the mail P2 fixes.
6. **No estate move is ahead.** The consolidation onto the school host happened on 2026-09-24
   ([estate-migration](../infrastructure/estate-migration.md)), so "D2 re-measured on the migration
   target" and "the egress address of the migration target" are obsolete: D2 was measured on
   2026-11-27 on the host production runs on today.
