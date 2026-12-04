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

### 6. A web sign-in can be "temporaire": the passing computer ("ordinateur de passage")

**The owner's answer, 2026-12-03**, to the orphan-device measurement of the same day (233 orphan
devices, 216 of them browsers, nearly all one-off web visits by people who use the phone app; each
browser stays a full MLS member of every group for ever and its queued rows pile up - 27k):
*"Connexion web « temporaire »"* - at web sign-in the person can tick « ordinateur de passage ». That
device reads and writes, but it is NOT a durable member of the account's groups, and it disappears
when it is closed. Nothing is lost, and the orphan is no longer created.

- **Principle 1, your messages are yours** ([principes](../../principes.md)): a passing computer keeps
  nothing readable once its session ends - the device key stays tab-scoped ("Rester connecté" is
  never offered), the session's refresh cookie dies with the browser, and the next visit, or the
  sign-out itself, erases the account's local stores with the ONE device reset. E2EE is not weakened:
  the passing device is an ordinary MLS member while it lives (no server-side read path, no shared
  key), and it is removed from every tree by the members' existing revocation sweep once it ends.
- **Principle 2, the essential is never lost**: the account's OTHER devices are untouched and keep
  everything; what the passing device sent stays in every conversation; its history arrives through
  the existing history-bundle path a new device already uses.
- **What "ends" means is a proof, never a clock** (the standing directive): the session's own refresh
  deadline (twelve idle hours for a passing session, `VISITOR_SESSION_TTL_SECONDS`), a sign-out, a
  revocation or a replay - every ending writes, in the transaction that deletes the session, the
  order to retire the device it was bound to. Past the deadline no refresh can succeed, so the device
  provably cannot act again.
- **The lead's reversible choices** (lead, 2026-12-03, written here so nobody re-asks):
  1. Twelve idle hours for a passing session (an open tab renews hourly and never reaches it).
  2. The retired device is banned `retired`, not `owner`: nobody disowned it, its session ended.
  3. A passing sign-in on a browser that already holds the account's durable device ends THAT device
     too - the person declared the computer a passing one; the other devices keep everything.
  4. Offered in a browser only, never in the installed app, which is the person's own device.
- **Mechanism, tests and what is not covered**: [visitor-sign-in](../visitor-sign-in.md).
