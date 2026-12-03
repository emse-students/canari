## The owner's decisions of 2026-12-03: the minimum version after 1.8.6, and where backups live

Recorded so no question answered here is asked again. Charter principle 2, *the essential is never
lost* ([principes](../../principes.md)), is what the backups answer to; principle 4, independence, is
why they stay on campus.

1. **`minClientVersion` goes to `1.8.6` once BOTH stores publish `1.8.6`.** Builds `1.8.4` and
   `1.8.5` are then forced to update. This is the floor rule already written
   ([legacy-compatibility](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
   applied to the next stable: read both stores with `bun tools/play-vitals/vitals.mjs` and the App
   Store state, never infer them, then read `GET /api/version` on production AND dev. The raise is
   tracked as [its own entry](../backlog.d/raise-the-minimum-client-version-to-1-8-6-once-both-stores-serve-it.md).
2. **Backups stay on campus.** No commercial or third-party cloud destination.
3. **Immich photos are not added to the backup set**: the mirror is enough.
4. **Backup passwords stay on the servers for now.** Revisited with the archive encryption of
   [the backup entry](../backlog.d/coherent-campus-backups-one-design-encryption-restore-test-one-report.md).
5. **Le Cercle's offsite copy was fixed the same day**, and `backup-report.sh` covers it (#4404).
