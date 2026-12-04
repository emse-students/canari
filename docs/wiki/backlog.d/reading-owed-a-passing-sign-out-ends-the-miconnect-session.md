## Reading owed - a passing-computer ending ends the MiConnect session too, on a browser holding one account

target: 1.8.6

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md#the-miconnect-session-ends-with-every-passing-ending-p1-2026-12-04)):
the reset takes MiConnect's id_token before it erases the browser, and every passing ending leaves
through end-session. Reading on dev, desktop Chrome, a fresh profile holding ONE test account, once the
pre-release carrying it is deployed:

1. A passing sign-in, then « Se déconnecter »: the console says `passing ending: MiConnect id_token taken
   before the reset (present)` and `signout→MiConnect end-session (document)`, never `MiConnect session
   NOT ended`; then `GET /api/v3/core/users/me/` on MiConnect answers anonymous, and « Se connecter »
   asks for credentials.
2. Again, ending it by a replay (the previous refresh token presented 70 s after a used rotation): the
   tab leaves through end-session (`passing ending: leaving through MiConnect end-session`), MiConnect
   answers anonymous.
3. Again, then close the browser and reopen the site: the boot's refused refresh erases the copy and
   leaves through end-session, which comes back to `/login`.
