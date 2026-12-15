## The owner's decisions of 2026-12-03: the minimum version after 1.8.6, and where backups live

Recorded so no question answered here is asked again. Charter principle 2, *the essential is never
lost* ([principes](../../principes.md)), is what the backups answer to; principle 4, independence, is
why they stay on campus.

1. **`minClientVersion` goes to `1.8.6` once BOTH stores publish `1.8.6`.** Builds `1.8.4` and
   `1.8.5` are then forced to update. This is the floor rule already written
   ([legacy-compatibility](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
   applied to the next stable: read both stores with `bun tools/play-vitals/vitals.mjs` and the App
   Store state, never infer them, then read `GET /api/version` on production AND dev. The raise is
   tracked as its own entry, done on 2026-12-06 (the floor reads `1.8.6`).
2. **Backups stay on campus.** No commercial or third-party cloud destination.
3. **Immich photos are not added to the backup set**: the mirror is enough.
4. **Backup passwords stay on the servers for now.** Revisited with the archive encryption of
   [the backup entry](../backlog.d/backups-retention-and-gdpr.md#p2---coherent-campus-backups-one-design-archive-encryption-a-nightly-restore-test-one-report).
5. **Le Cercle's offsite copy was fixed the same day**, and `backup-report.sh` covers it (#4404).

### 6. A web sign-in can be "temporaire": the passing computer ("ordinateur de passage")

**The owner's answer, 2026-12-03**, to the orphan-device measurement of the same day (233 orphan
devices, 216 of them browsers, nearly all one-off web visits by people who use the phone app; each
browser stays a full MLS member of every group for ever and its queued rows pile up - 27k):
*"Connexion web « temporaire »"* - at web sign-in the person can tick « ordinateur de passage ». That
device reads and writes, but it is NOT a durable member of the account's groups, and it disappears
when it is closed. Nothing is lost, and the orphan is no longer created.

- **Principle 1, your messages are yours** ([principes](../../principes.md)): a passing computer keeps
  nothing of the account once its session ends - the device key stays tab-scoped ("Rester connecté"
  is never offered), the session's refresh cookie dies with the browser (unless the browser restores
  its session; the twelve-hour deadline holds regardless), and the sign-out itself, or the next visit,
  erases the account's local stores with the ONE device reset, which never reaches another account
  the browser keeps.
  Between a closed browser and the next visit the message bodies are sealed under a key that is not on
  the disk, but the conversation list (names, read state) is stored in clear and stays readable there
  until that visit - said as such on the login page and in [visitor-sign-in](../visitor-sign-in.md),
  and planned to close in [a passing computer keeps no readable metadata after a close](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-passing-computer-keeps-no-readable-metadata-after-a-close). E2EE is not weakened:
  the passing device is an ordinary MLS member while it lives (no server-side read path, no shared
  key), and it is removed from every tree by the members' existing revocation sweep once it ends.
- **Principle 2, the essential is never lost**: the account's OTHER devices are untouched and keep
  everything; what the passing device sent stays in every conversation; its history arrives through
  the existing history-bundle path a new device already uses.
- **What "ends" means is a proof, never a clock** (the standing directive): the session's own refresh
  deadline (twelve hours from the sign-in for a passing session, `VISITOR_SESSION_TTL_SECONDS`), a sign-out, a
  revocation or a replay - every ending writes, in the transaction that deletes the session, the
  order to retire the device it was bound to. Past the deadline no refresh can succeed, so the device
  provably cannot act again.
- **The lead's reversible choices** (lead, 2026-12-03, written here so nobody re-asks):
  1. Twelve hours ABSOLUTE from the sign-in for a passing session: no refresh moves the deadline,
     every refresh token of the session carries the same `exp` (review of #4427: an idle window let an
     open tab, or a browser restoring its session cookies, keep the session for ever).
  2. The retired device is banned `retired`, not `owner`: nobody disowned it, its session ended.
  3. **Lead, review of #4427, replacing "takes that device over"**: a passing sign-in of an account
     this browser already keeps DURABLY is REFUSED. The server's answer names the account, so the
     session it just opened is ended at once (it named no device, nothing is retired), nothing is
     adopted, nothing is taken over or wiped, and the person is told that this computer already keeps
     their account (`auth_visitor_refused_durable`). An ordinary sign-in will not clear that state - a
     sign-out keeps the stores by the owner's decision - so the message names the one control that
     does: removing the device from "Sécurité & appareils" on another device. **What the refusal does
     cost**: the passing sign-in's cookie has already replaced the browser's durable refresh cookie for
     that account (one cookie per browser), and the refusal ends that passing session - so the durable
     session is no longer reachable from this browser. The person signs in again, ordinarily, and the
     account's stores are kept.
  4. Offered in a browser only, never in the installed app, which is the person's own device - and
     core-service refuses `visitor: true` from the app's own origins.
  5. What a revoked or ended device erases on the web is a fact about the browser (review of #4427), as
     it is on native: the account alone when the browser recorded another account's device identity,
     the whole browser store otherwise - for every cause, so a passing computer never costs its owner
     the account they keep there.
- **Mechanism, tests and what is not covered**: [visitor-sign-in](../visitor-sign-in.md).
