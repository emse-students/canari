## P2 - One tap from Canari signs the user into Sky and Le Cercle: the production reading, after the first stable (2026-12-03)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Built: Le Cercle's and Sky's `handoff` flags are ON in `libs/contracts/ecosystem-sites.json` since
2026-12-03, every gate measured that day ([the design note, section 0](sign-in-handoff-to-the-ecosystem-sites-and-migallery-notifications.md#0-where-it-stands-2026-11-08)).
Dev mints nothing and neither site has a dev estate, so this reading is taken on production, on the
FIRST stable carrying the flags (the tier is moved with every shipped version until then), with test
accounts only, in a browser holding no Sky, Le Cercle or MiConnect cookie:

1. **Sky**: an ICM test account opens Sky from Canari's launcher (web, then the Mi 9T): the interstitial
   names it with its photo, "Continuer" lands on `/` signed in, with no MiConnect prompt; the address
   bar shows no token; core-service logs one `[HANDOFF] minted aud=sky`, Sky one redemption.
2. **Le Cercle**: the same with a member test account: lands signed in on `/`.
3. **Replay**: the same token POSTed a second time (captured from the landing page's request, by curl
   with the site's `Origin`) answers `409 replayed`; a third from another `Origin` answers `403 bad_origin`.
4. **Refusals as after OIDC**: a non-ICM test account on Sky lands on MiConnect, whose callback sends it
   to `/unauthorized` (the handoff answers `not_admitted` or `unknown_user`); a Le Cercle account
   missing a required claim (staff) is refused by Le Cercle's callback the same way.
5. **The step-up**: on each site, the handoff session's first write (Sky: a relink on `/account`; Le
   Cercle: any form action) is sent through MiConnect, then succeeds.

Delete this file on PASS, and close H6/H7 in the design note.
