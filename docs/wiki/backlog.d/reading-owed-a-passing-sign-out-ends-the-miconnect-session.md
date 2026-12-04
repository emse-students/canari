## Reading owed - a passing-computer ending signs out of MiConnect and the school CAS, on a browser holding one account

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Built for `1.8.7` ([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)):
the reset records the owed leave durably before it erases the browser, and every passing ending leaves
through MiConnect's end-session, then the school CAS's logout. The MiConnect half of items 1-3 and 5 was
read on `1.8.7-alpha.3`, and item 4's flow leg with other applications' sign-out on the `1.8.7` stable
(both below). What stays owed:

1. **The CAS ticket, with an account that signs in through the CAS** (the owner's hand: a password test
   account has no CAS session, so it cannot show this half). On dev, desktop Chrome, a fresh profile
   holding ONE account: a passing sign-in through the CAS, then « Se déconnecter »; the tab ends on the
   CAS's "Logout successful" page as in the reading below, and then « Se connecter » -> « Continue with
   CAS EMSE » must ask for the CAS password. The CAS hop is the one leg nothing proves in code (no
   return), so this reading IS its proof: the CAS ticket must be gone, not only the page shown.
2. **With an Alumni account, if dev has one** (the owner's hand): the box shows the Alumni hint; after the
   passing sign-out, whether « Mines Saint-Etienne Alumni » still answers silently is the reading the
   [Alumni entry](p1-a-passing-ending-leaves-the-alumni-session-open.md) owes.

### Reading 2026-12-04, 1.8.7-alpha.3

Dev serving `1.8.7-alpha.3` (`/_app/version.json` names `d79eec6`), desktop Chrome 158 at 1440x900, a
fresh profile, a dev password test account signed in through « Se connecter avec un mot de passe » with
« Ordinateur de passage » ticked, the PIN entered (a passing MLS device enrolled each time). Every
console line and document hop recorded over CDP. "Signed out of MiConnect" means: in that browser,
MiConnect `/api/v3/core/users/me/` answered `Informations d'authentification non fournies` (it named the
account before the ending), the dev origin's `localStorage` held neither `canari.passing.leave` nor
`canari_oidc_id_token`, and « Se connecter avec un mot de passe » opened MiConnect's password form
(nothing signed in silently). In every passing ending the CAS hop was `GET https://cas.emse.fr/cas/logout`
-> 200, title "CAS - Central Authentication Service Déconnexion réussie". `MiConnect session NOT ended`
was never logged.

| Item | Verdict | Evidence |
| --- | --- | --- |
| 1, « Déconnexion » | **PASS** (MiConnect half); CAS ticket **OWED** (owed item 1) | `[VISITOR_LEAVE] leave owed (id_token present)`, `[RESET] kept 2 key(s) of the owed passing leave`, `leaving through MiConnect end-session (leg 1; ...)`; `end-session/?id_token_hint=...&post_logout_redirect_uri=<dev>/login&state=<uuid>` -> 302 `miconnect-invalidation-signout` -> `/login?state=<the same uuid>`, `MiConnect signed out (its return carried the state) - leaving through the school CAS`, then the CAS page, 2 s after the click. Signed out of MiConnect. The main « Se connecter » then stopped on MiConnect's source choice (« Continue with CAS EMSE » / « ... Alumni »), and « Continue with CAS EMSE » on the CAS login form: expected for an account with no CAS session, so not the proof. |
| 2, replay | **PASS** (MiConnect half) | The refresh cookie read after the sign-in, one rotation by a reload (`refresh✓`), and that previous cookie put back 85 s after it: the reload's `refresh✗401`, `[VISITOR] The passing-computer session ... has ended`, `leave owed (id_token present)`, `[AUTH] Session expired on a passing computer - leaving through its identity providers.`, the same two hops with the state returned. Signed out of MiConnect. |
| 3, tab closed mid-hop | **PASS** (MiConnect half) | The MiConnect end-session request held over CDP (never answered) and the tab closed while it was held; the site opened in another tab of the same browser: its first load logged `leaving through MiConnect end-session (leg 2; ...)` (a leg of its own, as designed), came back with that leg's state, and went on to the CAS. Signed out of MiConnect. A first attempt held the request for 118 s and then let it through: the tab came back with its state and went on to the CAS too. |
| 4, a leave that does not come back | **Client PASS; flow leg FAIL - environment, not a regression of #4438** (read again on the stable, 2026-12-05: PASS) | MiConnect signed in first, then on `/login` the marker `{"state":"x"}` and the sign-in's id_token with one signature character changed. Load 1: `leaving through MiConnect end-session (leg 1; ...)`, end-session answered **400** "Bad Request" (MiConnect's refusal; no state returned). Load 2 (Back, served from the back/forward cache: `shown again from the back/forward cache after a hop - reloaded`): `[VISITOR_LEAVE] MiConnect and the school CAS are signed out through the passing-leave flow, WITHOUT a return (never-returned)` at error, then `GET https://miconnect.emse.fr/if/flow/canari-passing-leave/` -> **404** "Not Found" (anonymous `curl` of the flow: 404 as well), and MiConnect `/users/me/` STILL named the account. The flow ships in `40-authentication.yaml`, which only the stable applies (above). Load 3: an ordinary `/login`, no marker, no token, « Se connecter avec un mot de passe » usable. |
| 5, refused passing sign-in | **PASS** (MiConnect half) | A durable sign-in of the same account (PIN entered), « Déconnexion » (the ordinary sign-out kept `mls_device_id_<user>`), then a passing sign-in: `[VISITOR] passing sign-in refused: this browser keeps <user> durably - ending the session just opened, nothing local touched`, `[A] visitor refused: the session just opened is ended (200)`, `leave owed`, the same two hops with the state returned. Back on Canari in that tab, `/login` showed the refusal sentence (« Cet ordinateur garde déjà votre compte Canari ... »); after a reload it was gone. `mls_device_id_<user>` was still there. Signed out of MiConnect. |
| 6, Alumni | **OWED** (owed item 2) | No Alumni account on the bench. |

**Other applications' sign-out, read-only, today:** `/flows/-/default/invalidation/` on MiConnect redirects
to `/if/flow/default-invalidation-flow/`, anonymous (`curl`, 302) and signed in (the browser, which then
landed on MiConnect's own sign-in page, not on the CAS). This reads the state BEFORE #4438's blueprints are
applied; the reading of 2026-12-05 reads it after.

**Noise met:** the CSP inline-script line on every load, `[POSTS] attached form ... could not be read` and
`Failed to fetch presence` after a sign-out, the 410 on `/api/users/me/notes`, all already in the
[noise entry](p3-noise-met-during-the-2026-12-04-web-readings.md), which also takes the one new line: the
refused passing sign-in logged at `error`.

### Reading 2026-12-05, 1.8.7 stable

The `1.8.7` stable applied #4438's MiConnect blueprints (the flow `canari-passing-leave`, the brand's
explicit `flow_invalidation`). Dev serving `1.8.7-alpha.4` (`/_app/version.json` names `a7528cd`),
desktop Chrome 158 at 1440x900, a fresh profile driven over its debugging port by a script reading the
test credentials file directly (no secret printed), the dev-only password test account. Every console
line and document hop recorded over CDP.

| Item | Verdict | Evidence |
| --- | --- | --- |
| A, item 4's flow leg (was owed item 2) | **PASS** | A passing sign-in (« Ordinateur de passage » ticked, « Se connecter avec un mot de passe ») kept the id_token; the dev origin's data was then cleared (MiConnect's cookies kept), and MiConnect `/api/v3/core/users/me/` named the account. On `/login`, the marker `{"state":"x"}` and that id_token with one signature character changed. Load 1 (reload): `leaving through MiConnect end-session (leg 1; ...)`, end-session answered **400** (no return, as designed). Load 2 (Back, from the back/forward cache: `shown again from the back/forward cache after a hop - reloaded`): `[VISITOR_LEAVE] MiConnect and the school CAS are signed out through the passing-leave flow, WITHOUT a return (never-returned)` at error, `GET https://miconnect.emse.fr/if/flow/canari-passing-leave/` -> **200** (the flow now runs; anonymous `curl` 200 too, 404 yesterday), then within a second `GET https://cas.emse.fr/cas/logout` -> 200, title "CAS - Central Authentication Service Déconnexion réussie". MiConnect `/users/me/` afterwards: 403 `Informations d'authentification non fournies`. Load 3: an ordinary `/login`, neither `canari.passing.leave` nor `canari_oidc_id_token` in `localStorage`, « Se connecter avec un mot de passe » present. |
| B, other applications' sign-out | **PASS** | Signed in to MiConnect directly (its password flow, no application; `/users/me/` named the account), then `/flows/-/default/invalidation/`: hops `/flows/-/default/invalidation/` -> `/if/flow/default-invalidation-flow/` -> `/` -> `/flows/-/default/authentication/` -> `/if/flow/miconnect-auth/` (MiConnect's own sign-in page); no hop to `canari-passing-leave` nor to `cas.emse.fr`; `/users/me/` anonymous afterwards. Anonymous: the same five hops, the same landing; anonymous `curl`: 302 to `/if/flow/default-invalidation-flow/`. The brand's explicit `flow_invalidation` names the same default flow as before the stable. |

Owed items 1 (the CAS ticket) and 2 (Alumni) stay the owner's: both need a real account.

**Met on the way, not this entry's subject:** MiConnect's password flow started with no application
(`/if/flow/password-login/`, used for B) ends on `/` -> `/application/launch/canari/` -> production
Canari, which booted anonymous (`refresh✗401`, `/login`); nothing was signed in there. The test
account was shown MiConnect's terms page during A's sign-in and the reader ticked it (the rig's consent
for a test account, `idpform.mjs`). Console noise: the CSP inline-script line on every dev load, already
in the [noise entry](p3-noise-met-during-the-2026-12-04-web-readings.md).
