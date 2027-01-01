## P2 - One-tap sign-in to Sky, Le Cercle and MiGallery: production readings and the MiGallery notice switch

target: 1.12.6

Nothing is left to BUILD (the stale sentences about N2 and MiGallery's `/cgu` are gone: merged, MiGallery #548, #549, #555). The handoff is built and its flags are ON for MiGallery, Sky and Le Cercle
(`libs/contracts/ecosystem-sites.json`; mechanism in [sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)).
MiGallery's half of the notices (N2, its `/cgu` and the ledger) is merged (MiGallery #548, #549, #555); its contract is
[canari-notices](https://github.com/emse-students/MiGallery/blob/main/docs/wiki/canari-notices.md) and Canari's side is
[migallery-notices](../migallery-notices.md). What is left is the notice switch and the readings below (the lead, test
accounts only). Delete this entry when all of them passed.

### P2 - One tap from Canari signs the user into Sky and Le Cercle: the production reading, after the first stable (2026-12-03)

Dev mints nothing and neither site has a dev estate, so this is read on production, in a browser holding no Sky, Le Cercle
or MiConnect cookie:

1. **Sky**: an ICM test account opens Sky from the launcher (web, then the Mi 9T): the interstitial names it with its
   photo, "Continuer" lands on `/` signed in, no MiConnect prompt, no token in the address bar; core-service logs one
   `[HANDOFF] minted aud=sky`, Sky one redemption.
2. **Le Cercle**: the same with a member test account.
3. **Replay**: the same token POSTed again (curl, the site's `Origin`) answers `409 replayed`; from another `Origin`, `403 bad_origin`.
4. **Refusals as after OIDC**: a non-ICM account on Sky lands on `/unauthorized`; a Le Cercle account missing a required claim is refused the same way.
5. **Step-up**: on each site the handoff session's first write (Sky: a relink on `/account`; Le Cercle: any form action) goes through MiConnect, then succeeds.

### P2 - one tap from Canari signs the user into its MiConnect sites, and MiGallery's notifications go through Canari (owner, 2026-11-07: decided; Canari's half of the handoff built 2026-11-08, MiGallery's flag ON 2026-11-14, Le Cercle's and Sky's 2026-12-03)

Decisions that hold (owner, 2026-11-07): no separate MiGallery app, its notifications go through Canari; the gallery notice
is OFF by default (opt-in); it is sent ONLY to devices on content-free push (wake); no "announce this album" action, ever;
the handoff covers only the sites Canari opens that sign in through MiConnect.

**The switch (decided by the lead, 2026-12-31, reversible):** `MIGALLERY_NOTICE_KEY` set and MiGallery's
`CANARI_NOTICES_ENABLED` on, **dev first**, production after the stable that carries the two readings below
([order](../migallery-notices.md#the-switch-on-order-taken-by-the-lead-during-the-owners-absence-2026-12-31-reversible)).

- **The invitation, on dev**: a test account named by a batch while opted out sees the card once on the notifications
  page, "Activer" turns the `gallery` category on, and the card never returns on a second device.
- **The notice and its tap, on the Mi 9T with the switch on**: a batch spanning two ingestion ticks gives ONE push per
  phone, the tap opens Canari then MiGallery signed in on `/mes-photos`; with the category off, none.
