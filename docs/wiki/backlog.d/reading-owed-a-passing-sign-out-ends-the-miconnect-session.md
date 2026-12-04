## Reading owed - a passing-computer ending signs out of MiConnect and the school CAS, on a browser holding one account

target: 1.8.6

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)):
the reset records the owed leave durably before it erases the browser, and every passing ending leaves
through MiConnect's end-session, then the school CAS's logout. Reading on dev, desktop Chrome, a fresh
profile holding ONE account, once the pre-release carrying it is deployed, **with an account that signs
in through the CAS** (a password test account cannot show the CAS half), and with an Alumni account if
dev has one:

1. A passing sign-in through the CAS, then « Se déconnecter »: the console says `[VISITOR_LEAVE] leave
   owed (id_token present)` then `leaving through MiConnect end-session`; the tab comes back to
   `/login?state=...`, logs `MiConnect signed out (its return carried the state) - leaving through the
   school CAS`, and ends on the CAS's "Logout successful" page. Never `MiConnect session NOT ended`.
   Then `GET /api/v3/core/users/me/` on MiConnect answers anonymous, and « Se connecter » -> CAS asks
   for the CAS password - the CAS hop is the one leg nothing proves in code (no return), so this
   reading IS its proof: the CAS ticket must be gone, not only the page shown.
2. Again, ending it by a replay (the previous refresh token presented 70 s after a used rotation): the
   same two hops, the same result.
3. Again, then close the TAB during the sign-out (before MiConnect answers) and reopen the site: the
   first load sends the leave (`localStorage['canari.passing.leave']` was there), same result.
4. A leave that does not come back: in the console set `localStorage['canari.passing.leave']` to
   `{"state":"x"}` and `canari_oidc_id_token` to a token with one character of its signature changed,
   then reload twice. The first load bounces through MiConnect's refusal, the second logs
   `never-returned` and goes to the passing-leave flow, which ends on the CAS's "Logout successful"
   page (MiConnect AND the CAS signed out: check both as in 1), the third is an ordinary `/login` with
   « Se connecter » usable.
5. A passing sign-in of an account this browser keeps durably: refused, the tab goes through both hops,
   and back on Canari in that tab `/login` shows the refusal sentence once.
6. With an Alumni account, if dev has one: the box shows the Alumni hint; after the passing sign-out,
   whether « Mines Saint-Etienne Alumni » still answers silently is the reading the
   [Alumni entry](p1-a-passing-ending-leaves-the-alumni-session-open.md) owes.
