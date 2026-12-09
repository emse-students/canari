## P1 - Every site refuses to run inside a Meta in-app browser and sends the visitor out

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

Owner decision of 2026-11-25 ([decisions](../decisions/owner-decisions-of-2026-11-25.md)): Canari,
MiConnect, MiGallery, Sky, Le Cercle and Portail-etu answer a page request from the browser built
into Messenger, Facebook, Instagram or Threads with one blocking page, which leaves automatically
where the platform allows (Android: a no-package https VIEW intent; iOS 17+: `x-safari-https://`)
and otherwise gives the manual instruction and a copy button. Link-preview crawlers are never
blocked. Mechanism: [leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md).

**Built** (Canari's pull request): the shared definition `libs/leave-in-app-browser/`, Canari's hook
and app-shell guard, MiConnect's generated `gate` service, rehearsed on a throwaway stack.

**2026-12-07, owner ([decisions](../decisions/owner-decisions-of-2026-12-07.md)): the phone readings
and the Cloudflare Cache Rule are CLOSED** (the rule is declined, the readings taken as OK). The four
siblings are shipped and live in production, and MiConnect's `gate` went live on 2026-11-26 (22:37Z,
about 40 s of sign-in outage); the production `gate absent` row left `image-drift-known.txt`, and the
owner's own MiConnect sign-in through it was confirmed on 2026-11-27. The dev and test stacks' `gate
absent` rows of `infrastructure/deploy/image-drift-known.txt` (until 2026-12-31) leave when those
stacks run it; the date moves only with a reason written here.

**Owed, by the lead only, after this ships:** the gate's log route is fixed in code (`$leave_iab_route`
is mapped from `$request_uri` in `libs/leave-in-app-browser/nginx.ts`, the gate regenerated). Recopy
the generated `infrastructure/authentik/leave-in-app-browser/nginx.conf` to the production host,
reload the `gate`, then read one `[leave-iab] interstitial served` line naming a real route. Delete
this entry when that line is read.

**2026-12-03 probe reading, production, all PASS** (curl with an Instagram Android or iOS 17
User-Agent plus `Accept: text/html` and `Sec-Fetch-Dest: document`): `sky.emse.fr`,
`gallery.mitv.fr`, `portail-etu.emse.fr`, `cercle.canari-emse.fr` (after its 301), `canari.emse.fr`
and `miconnect.emse.fr` all answer 200 with the "Ouvrir dans le navigateur" page, `Cache-Control:
no-store` and `Vary: User-Agent`. The same URL with a `facebookexternalhit` crawler UA or an iOS
Safari UA gets the real page (title intact, so preview cards keep working), and a `Sec-Fetch-Dest:
empty` fetch of `/robots.txt` is never gated.
