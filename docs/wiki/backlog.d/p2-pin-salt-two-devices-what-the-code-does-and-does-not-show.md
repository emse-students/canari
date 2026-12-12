## Reading owed - PIN reset attempt fence: a reset whose answer was lost, settled on a phone (2026-11-20)

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T + one dev test account, read-only dev delivery log
reading-procedure: Start forgot-PIN and cut the network during the pin-reset POST, restore it and sign in; PASS = the dev delivery log carries the "[PIN_RESET] fence of an attempt" line naming the attempt, the client log shows the settle before the salt read, and the new PIN works or the old one is kept with no half state and no lock-out.

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): no `[PIN_RESET]` line of any kind in the production window (about 60 h), so no reset ran; the item stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The PIN-gate audit of 2026-11-20 (row 19) reported a "ping-pong" of the PIN salt between two devices; read in the code, that loop does not exist (the salt changes only when `pin-reset` deletes the verifier). The two adjacent races the reading found are built: the first `GET pin-salt` mint is idempotent and the first `pin-check` is one conditional write (#3909), and each reset is an ATTEMPT the client names and the server keeps the fate of (`pin_reset_attempt`, migration 060, #4373), a settle fencing it before it reads the salt ([auth](../frontend/modules/auth.md#the-attempt-fence-2026-12-02)).

**Owed, one reading on dev (lead, bench phone):** a forgot-PIN reset with the network cut during the POST, then a sign-in that settles it (`[PIN_RESET] fence of an attempt` in the delivery log).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev, the Mi 9T on a test account: start a forgot-PIN reset and cut the network during the `pin-reset` POST (airplane mode or Private DNS to a dead host), so the answer is lost.
2. Restore the network and sign in again so the client settles the attempt.
3. Read dev's delivery log (read-only) for `[PIN_RESET] fence of an attempt` naming the attempt, and the client's log for the settle before the salt is read.
4. PASS: the fence line is present, the sign-in settles the attempt (the new PIN works or the old one is kept, never a half state), and the account is not locked out.
