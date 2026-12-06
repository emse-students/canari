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
   [the snapshot version](../backlog.d/reading-owed-the-mls-snapshot-guard-compares-versions-only-within-one-document.md)).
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
7. **The lead switches the school mail on in production by itself, for everyone**:
   `MAIL_RELAY_ENABLED` and `mail_mode`, once the mail readings pass and the mail P2 fixes are merged.
   It then watches Partage refusals for 48 h and switches off if needed
   ([mail-client](../mail-client.md), D12).
8. **No warning before a departing member's mailbox closes.** The clear error already shown when the
   mailbox is closed is enough; the "date a mailbox closes" item left the Open section of
   [mail-client](../mail-client.md).
9. **The lead takes the authentik `2026.8.6` -> `2026.11.0` bump** (Dependabot #4228): dev first, with
   sign-ins checked on Canari, Sky, MiGallery and Le Cercle, then production with the next stable,
   after the morning preflight. Another agent does the work.
10. **A photo or video that is sent keeps its ORIGINAL file name, even a dated camera name
    (`IMG_20261129_143012.jpg`). This SUPERSEDES the 2026-11-29 decision** that a re-encoded file leaves
    as `photo.<ext>` / `video.<ext>` (#4365). Asked whether to keep only the names people chose and
    still neutralise the dated camera names, the owner chose "toujours le nom d'origine". The
    re-encoders keep the picked name's stem and set the extension of the new type (`reencodedMediaName`);
    an empty name alone falls back to `photo` / `video`, logged. The GPS, device and date METADATA
    inside the file is still stripped. No public text promised neutral names, so none changed
    ([video-preparation](../frontend/video-preparation.md)).
11. **A live's segments go to the object store, under a prefix the backup excludes** (slice 4 of
    [moving media-service's state to Postgres](../services/media-service.md#moving-the-state-to-postgres-owner-2026-12-05)).
    Asked because decision 2 names the live segments among what moves to Postgres, and bytes in
    `auth_db` would enter `pg_dump`, against D2 (replays are never backed up,
    [live-replays](../live-replays.md)). The owner: *"Peu importe"*. Under the standing rule, a reversible
    design question takes the recommended option: the object store under a `live/` prefix the object
    backup leaves out, which keeps D2 and needs no shared filesystem (the replay purge already deletes by
    prefix). Not a volume both replicas mount.
12. **A call answered on Canari's native ring connects without the fingerprint or the PIN; the
    messages stay locked until they are entered, and the phone's own unlock is still required**
    (option B of [calls](../frontend/modules/calls.md#answering-without-the-app-lock-owner-decision-2026-12-05)).
    Asked whether the answer may skip the app lock, the owner chose *"Oui, toujours"* (not a setting);
    asked whether it may also skip the phone's lock (B'), *"Téléphone déverrouillé"*. Principle 1 is
    kept as the app lock keeps it today: the lock is a screen in front of a key the phone already
    reads unattended (decision of 2026-10-22), and only the ringing call passes it. Only an answer
    from the ring's private intent opens the call-only session, never a link; no 12 h proof is
    written, so a call never extends the biometric window. It ships behind
    `platform_config.call_answer_unlock_mode`, `off` until its readings pass on the Mi 9T and the
    iPhone 12, then flipped by the lead. The answer also reaches the server at the tap, so an answer
    given in time is no longer lost to a slow unlock.
