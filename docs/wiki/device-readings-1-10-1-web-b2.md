# Web readings for 1.10.1 (batch 2, 2026-12-11)

Build `1.10.1-alpha.4` (dev build `dev.4348faa`, read from `/api/version`), dev estate only, seats W1, W2 and
W5 of the harness, desktop Chrome plus one Firefox 162 profile. Procedure and rules:
[readings campaign](readings-campaign-1-10-1.md). The two seats of the phone sittings were not touched.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| The MLS snapshot guard (a login whose saved state does not open rotates the identity, a stale write is not mistaken for it) | PASS (deleted) | W2: the last byte and a middle byte of the stored state blob (7.6 MB) were altered, then a reload. Console: `The saved state was ALTERED ... rotating the device identity: STATE_ALTERED`, `Rotating device identity`, `[WS] identity rotated`; the account opened usable, no `REFUSED as stale` line. A marker sent from it reached W1; after a sign-out and sign-in the rotated device id was reused with no second rotation and a reload read the marker back. The tab half passed on 2026-12-07 ([device-verification](device-verification.md)). |
| A reload hands the lead to its new page, a cancelled unload keeps it | PASS (deleted) | Chrome, W1: a `mailto:` click fired `beforeunload` only (locks `canari-tab-leader` and `canari-tab-serving` stayed held, a send went out at once, no `Page left while leading`, no `Promoted to leader`). A real unsaved-changes guard (the map editor): Stay kept the same page and locks, a send went out at once; Leave logged `Leadership acquired (Web Locks)` on the new page and `leader link published: connected`, no loop. Firefox 162 (passing session, driven over WebDriver BiDi): a reload while leading kept both locks, then `Page left while leading` followed by `Leadership acquired` 0.4 s later and `leader link published: connected`, no promotion reload and no loop. Limit: the harness composer driver could not confirm a Firefox message round trip (the conversation tile picked was not the DM), so the Firefox half proves the hand-over, not a send. |
| A passing-computer sign-in ends its device (sign-in, gate, sign-out, orphans) | PASS (deleted), production orphan count not taken | W5, peer account, three passing cycles: `/api/auth/sessions` `visitor:true` with the 12 h deadline; the PIN gate offers no "Rester connecte"; a message went both ways with W1. Each sign-out logged `[PUSH_SESSION_END] queued`, `[VISITOR] device retired ... status=device_retired` and chat-delivery `[VISITOR_END] ... reason=retired groupsCleaned=79 keyPackagesDeleted=1`; the three devices then hold 0 queued rows, 0 key packages and 0 sessions, with a revocation row each. The `[ORPHAN_DEVICES]` shape computed on dev by SQL replica: 27 devices before and after (the same set as the 14:26 line), none of mine. The read-only production count was NOT taken (production is out of this sitting's reach). |
| A passing-computer sign-in leaves no device and no local copy | PASS (deleted) | After each of the three sign-outs: 0 IndexedDB databases, only non-user localStorage keys (hint, locale). Closed browser past the deadline: refresh refused, store empty. Open tab past the deadline: refresh answered 404, `[A] clear (visitor-ended)`, then the CAS logout and the school site; the next passing sign-in asked for credentials again (the CAS session is gone). A passing sign-in of an account the profile keeps durably is refused and ends at the CAS logout, log `ended before naming a device - nothing to retire`. Roster pass: the next load of W1 (same account, same groups) logged `[STRAY] compared 34 tree(s)` and removed the revoked leaves in 12 trees. The hourly deadline sweep (15:25 UTC, an hour after the core boot) logged `[VISITOR] 4 passing-computer session(s) reached their deadline - ended, their devices queued for retirement`, then four `[VISITOR_END] ... reason=retired` lines; no visitor row remained. |

Dev writes (reversible, dev only, test accounts): `auth_sessions."expiresAt"` of four passing-computer
sessions was set to one minute in the past so the deadline paths could be read; the rows are the test's
own and the hourly sweep deletes them, nothing to restore.

## Observations to triage

- **Open-tab expiry leaves an empty shell.** After `clear (visitor-ended)` in an open tab, one IndexedDB
  database (every store empty but a meta row) and one `history_last_connected` localStorage key appeared
  140 ms after the clear: a late write racing the erase. No message data; the closed-browser path does not
  show it. Not re-run for determinism; see the backlog entry
  [the late write after a visitor-ended clear](backlog.d/p3-a-late-write-after-a-visitor-ended-clear-leaves-an-empty-store.md).
- The roster pass was observed through W1 (same account as the phone), not through the phone's own log.
- The first message sent from a freshly enrolled Firefox device did not show within 2.5 s; not conclusive
  (the device had just joined), not reproduced.
