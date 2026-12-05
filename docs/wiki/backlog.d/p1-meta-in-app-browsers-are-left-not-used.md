## P1 - Every site refuses to run inside a Meta in-app browser and sends the visitor out

target: 1.9.0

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

**Owed, in order:**

1. The owner's one-off Cloudflare Cache Rule for dev ([the exact rule](../frontend/leaving-in-app-browsers.md#devs-cloudflare-cache---the-owners-one-off-rule)).
2. The owner's readings on the `1.8.2` pre-release ([the list](../frontend/leaving-in-app-browsers.md#4-what-the-owner-reads-on-his-phone)).
3. **The four siblings are SHIPPED and live in production** (checked 2026-12-03: Sky #194 and Portail-etu #131 merged 2026-11-25, MiGallery #483 in v2.25.0, Le Cercle !42 merged 2026-11-26; see the probe table below). Owed: the owner's readings on a real phone ([the plan](../frontend/leaving-in-app-browsers.md#6-the-siblings---sky-migallery-portail-etu-le-cercle)).
4. MiConnect's `gate` on production, a hand step by the lead, ONLY once all four have shipped ([the step](../frontend/leaving-in-app-browsers.md#miconnect-in-production---the-hand-step)). Each stack's `gate absent` row of `infrastructure/deploy/image-drift-known.txt` (until 2026-12-31) leaves when that stack runs it; the date moves only with a reason written here.

**2026-11-26: step 4 is DONE for production.** MiConnect's `gate` went live at 22:37Z (about 40 s of
sign-in outage while the stack switched), and the production `gate absent` row left
`image-drift-known.txt`; the owner's own MiConnect sign-in through it was confirmed on 2026-11-27.

**The gate's log route is FIXED in code**: `$leave_iab_route` is now mapped from `$request_uri` in
`libs/leave-in-app-browser/nginx.ts` and the gate regenerated (test: the generated config carries the
`$request_uri` map). **Owed with it, by the lead after this ships:** recopy the generated
`infrastructure/authentik/leave-in-app-browser/nginx.conf` to the production host and reload the
`gate`, then read one `[leave-iab] interstitial served` line naming a real route.

**2026-12-01, phones lane: NOT PRODUCIBLE on the bench phones, OWED TO THE OWNER.** The reading is a link opened from inside Messenger, Facebook, Instagram or Threads on the owner's phone ([the list](../frontend/leaving-in-app-browsers.md#4-what-the-owner-reads-on-his-phone)); the lane opens no application but Canari on the Mi 9T (it carries the owner's personal apps), and the iPhone 12 is a bench account's phone with no such app signed in. The precondition that lifts it: a Meta app signed in on a bench handset, or the owner's own reading.

**2026-12-03 probe reading, production, all PASS** (curl with an Instagram Android or iOS 17
User-Agent plus `Accept: text/html` and `Sec-Fetch-Dest: document`): `sky.emse.fr`,
`gallery.mitv.fr`, `portail-etu.emse.fr`, `cercle.canari-emse.fr` (after its 301), `canari.emse.fr`
and `miconnect.emse.fr` all answer 200 with the "Ouvrir dans le navigateur" page, `Cache-Control:
no-store` and `Vary: User-Agent`. The same URL with a `facebookexternalhit` crawler UA or an iOS
Safari UA gets the real page (title intact, so preview cards keep working), and a `Sec-Fetch-Dest:
empty` fetch of `/robots.txt` is never gated. What probes cannot read, still owed on a real phone
with Meta apps installed (not the bench phones): items 1 to 8 of
[the list](../frontend/leaving-in-app-browsers.md#4-what-the-owner-reads-on-his-phone) on each
sibling, above all whether the automatic exit fires (2, 3), the Android app handoff (4) and the
link preview card (7).
