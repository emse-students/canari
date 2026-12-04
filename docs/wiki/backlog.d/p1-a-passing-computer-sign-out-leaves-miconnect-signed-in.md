## P1 - a passing-computer sign-out leaves the browser signed in to MiConnect, so the next person's « Se connecter » opens the account that left

target: 1.8.7

Read on dev, `1.8.7-alpha.1`, desktop Chrome, 2026-12-04, twice
([reading](reading-owed-a-passing-computer-sign-in-leaves-nothing.md#read-on-dev-187-alpha1-desktop-chrome-2026-12-04---failed-on-one-point-the-rest-passed)).
A passing sign-in, then « Se déconnecter » from the dashboard, on a browser holding no other account:
the Canari side is right (session ended, device retired, every store erased), and then the console says

```
[A] signout: MiConnect session NOT ended (no-id-token) - the next sign-in on this device may be answered by the account that left
```

and it is true: the browser still holds `authentik_session`, `GET https://miconnect.emse.fr/api/v3/core/users/me/`
answers the test account (both times). What that cookie gives the next person was read once, on the
same browser after a passing session of the other test account had ended: one click on « Se
connecter » with nothing typed opened a new Canari session for the account that had just left (core
`[AUTH] sign-in`), stopped only by the PIN gate. The
same browser after an ORDINARY sign-out reaches `miconnect-invalidation-signout` and MiConnect answers
anonymous. A passing sign-out beside another kept account reaches it too.

**Cause, from the code.** The passing sign-out (`endSessionByChoice` -> `endVisitorSessionImpl` ->
`wipeRevokedDevice(..., 'visitor')`) erases the WHOLE browser store when no other account is recorded
(`[RESET] no other account in this browser - the whole browser store is wiped`), and that wipe takes
`localStorage['canari_oidc_id_token']` with it. `leaveSignedOut` (`frontend/src/lib/stores/auth.ts`)
runs afterwards and reads the id token to build MiConnect's end-session request: it finds none, plans
`local-only` with `no-id-token`, and only warns. The order is the defect: the id token is the
credential of the step that comes AFTER the erasure, so it must be taken (or the MiConnect sign-out
planned) BEFORE the reset, and a passing sign-out that cannot end MiConnect is a failure of the
feature's promise (principle 1), not a warning.

**Not this entry:** the closed-browser and deadline endings: `authentik_session` is a browser-session
cookie, so a closed browser drops it with the refresh cookie (read the same day: absent after
`Browser.close`). **To decide in the fix:** an ending nobody chose also left MiConnect signed in - after
the replay ending read the same day (the browser wiped itself on the revocation), MiConnect still
answered that account, and one click signed it in again.

**The test that closes it:** a spec of the passing sign-out on a browser holding one account,
asserting the MiConnect end-session navigation carries the id token read before the wipe; and the
reading: after a passing sign-out, `GET /api/v3/core/users/me/` on MiConnect answers anonymous.
