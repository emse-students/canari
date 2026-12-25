## P2 - Ecosystem sign-in handoff to Sky, Le Cercle and MiGallery

target: 1.12.6

### P2 - One tap from Canari signs the user into Sky and Le Cercle: the production reading, after the first stable (2026-12-03)

The handoff is built and its flags are ON for MiGallery, Sky and Le Cercle (`libs/contracts/ecosystem-sites.json`;
mechanism in [sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)). Dev mints nothing and
neither site has a dev estate, so this is read on production (the `1.11.0` stable carries the flags), with test
accounts only, in a browser holding no Sky, Le Cercle or MiConnect cookie:

1. **Sky**: an ICM test account opens Sky from the launcher (web, then the Mi 9T): the interstitial names it with its
   photo, "Continuer" lands on `/` signed in, no MiConnect prompt, no token in the address bar; core-service logs one
   `[HANDOFF] minted aud=sky`, Sky one redemption.
2. **Le Cercle**: the same with a member test account.
3. **Replay**: the same token POSTed again (curl, the site's `Origin`) answers `409 replayed`; from another `Origin`, `403 bad_origin`.
4. **Refusals as after OIDC**: a non-ICM account on Sky lands on `/unauthorized`; a Le Cercle account missing a required claim is refused the same way.
5. **Step-up**: on each site the handoff session's first write (Sky: a relink on `/account`; Le Cercle: any form action) goes through MiConnect, then succeeds.

Delete this subject on PASS.

### P2 - one tap from Canari signs the user into its MiConnect sites, and MiGallery's notifications go through Canari (owner, 2026-11-07: decided; Canari's half of the handoff built 2026-11-08, MiGallery's flag ON 2026-11-14, Le Cercle's and Sky's 2026-12-03)

Decisions that hold (owner, 2026-11-07): no separate MiGallery app, its notifications go through Canari; the gallery
notice is OFF by default (opt-in); it is sent ONLY to devices on content-free push (wake); no "announce this album"
action, ever; the handoff covers only the sites Canari opens that sign in through MiConnect.

**Still to build: N2, C1 and the tap route.** N1 (the receiver, the `gallery` category, the receipts, migration 240) is
BUILT and switched off ([migallery-notices](../migallery-notices.md)); there is still no `/ecosystem/[site]` route, so the
push opens the notification list for now.

**The invitation is BUILT (2026-12-22, `target: 1.12.3`):** every known recipient was opted out on the day the receiver went live, so an account named by a batch while opted out is flagged once (migration 243) and offered the switch ONCE, as a card on the notifications page ([migallery-notices](../migallery-notices.md#the-invitation-offered-once-owner-2026-12-22-charter-principles-1-and-3)). Still owed: its reading on dev (a test account named by a batch sees the card, "Activer" turns the category on, the card never returns on a second device).

- **MiGallery side (N2, repo `../MiGallery`)**: ledger `face_notice_ledger (user_id, asset_id)` (batch = visible matches
  minus ledger, keyed by asset because the engine re-decides faces), a batch closes at the first ingestion tick whose
  pass found nothing new, one outbox row per closed batch written with the ledger rows and sent until a 2xx
  (`idempotencyKey` = batch id), the ledger inside the erasure transaction, behind `CANARI_NOTICES_ENABLED` (OFF).
- **Canari side (N1)**: `POST /api/external/gallery/notices` on social-service (one exact-path nginx location, since
  `/api/external` goes to core-service), auth by a per-caller key `MIGALLERY_NOTICE_KEY` in `x-api-key`, constant-time
  compare, not the shared `EXTERNAL_API_KEY`. Body `{ idempotencyKey, kind: "gallery_new_photos", recipients:
  [{ sub, newPhotos, toConfirm }] }`, counts only (no asset, album or face). Receipts table
  `external_notice_receipts (source, idempotency_key)` primary key, inserted before any push; a conflict answers 200 and
  sends nothing. Push through `PushService.notifyContent` with `collapseKey: gallery`, only to devices with
  `push_mode = wake` and envelope v2, above a `minAppVersion` floor.
- **Category**: new `gallery` in `apps/chat-delivery-service/src/services/push-category.ts` and its frontend mirror
  (the contract test pins both), `gallery_new_photos` -> `gallery`, default-disabled (an opt-in category, unlike the
  opt-out others). Text composed on the device from `contentKey` and counts (Paraglide fr and en).
- **Tap route**: `/ecosystem/[site]?dest=` in the frontend: mints through `openEcosystemSite` and opens; the push
  `deepLink` is `/ecosystem/migallery?dest=/mes-photos` (never `/mes-photos/confirmer`, off the dest allowlist).
- **C1, DONE on Canari's side 2026-12-21 (owner delegated it to the lead): register row C43 and section 4, the privacy policy, the DPIA rows. Still before N2's switch: MiGallery's `/cgu`** ([register](../compliance/register-of-processing-migallery-sky-cercle.md#4-migallery-controller-mitv),
  [dpia](../compliance/dpia-migallery-faces.md)).
- **How to check**: integration tests: same key twice -> one push; unknown `sub` -> counted, no push; category off -> no
  push; full-mode device -> no push; a two-tick import -> one outbox row; withdrawal deletes the ledger rows; a retried
  send reuses its key. Phone reading: a batch spanning two ticks gives ONE push per phone, the tap opens Canari then
  MiGallery signed in on `/mes-photos`; with the category off, none.
