## P2 - Alumni: merge across the sites, duplicate notices and directory

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026). What remains is production readings by the lead, work in the other repositories, and three Canari items that each wait on a fact this repository does not hold. The design and as-built are in [profiles-and-access](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183). Swept 2026-12-24: the "vous" register of `auth_*` and `guide_*` was already converted and is held by `frenchVoice.test.ts`; the pre-tick of the student box is built (`20-enrollment.yaml`, asserted by `test-enrollment-flow.py`)._

### The Alumni duplicate admin notice, owed on both phones (a reading for 1.8.3; owner, 2026-11-26)

Built (the fourth admin queue, [admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)); the native side (`social_admin_alumni_duplicate`, the `admin-alumni-duplicates` deep link) is read on a pre-release. Lead reading, on dev, the Mi 9T signed in as a test admin account (the iPhone leg is dropped, 2026-12-24: the bench iPhone is not detected; the page reconciler completes the backfill at any admin visit, so that one-off gesture is dropped too), ONE `alumni_duplicate_flags` row seeded on dev (a reversible dev write; the Mi 9T reading of 2026-11-30 was NOT taken: its account was not an admin):

1. Each admin phone rings ONE push "Doublon Alumni à rattacher" (no name) on the `social_admin_alumni_duplicate` channel; its tap opens `/admin/alumni-duplicates`; the bell, the dashboard tab, the Administration row and the queue row show the count.
2. One admin marks it for a merge: the other phone's count does not move, the bell row is gone at its next load, the page lists it under the open merges. Cancelling the mark rings NO new push.
3. Opening the page again never rings a second push for the same duplicate.

### P2 - Read the Alumni account-created push once its blueprint is applied

The new-account push of [D59](../profiles-and-access.md) rests on a MiConnect blueprint (`85-alumni-merge-push.yaml`) that has never run against a real authentik; unit tests prove Canari's half only. Lead reading, once the pre-release has deployed the blueprint to the test stack and `infrastructure/authentik/test-enrollment-flow.py` is green:

1. A NEW Alumni enrolment (identity no account holds, name matching a CAS-side account): authentik records `custom_alumni_account_created` and POSTs `accountUuid` to Canari's hook; core-service logs `account-created push received`, `duplicate ... flagged`, `telling the admins of 1 new duplicate(s)`; a global admin's phone rings WITHOUT opening the page.
2. Replay or sign in again: no second push (`known`). No matching CAS account: `skipped`, no push.
3. Opening the admin page afterwards: NO `found by the page reading, not flagged at creation` warning, and no push.
4. Make the hook answer 503 once: authentik re-delivers and the second delivery announces ONCE. If it does NOT retry, say so here (the durable alternative is a bounded Canari-side outbox, not a poll).

Delete this entry once read.

### P2 - The Alumni merge, Canari and MiConnect sides: deployed, the pre-1.8.3 merge repaired, and read

Built in `1.8.3` (D54, D55, D57). Still owed, by the lead:

- **The secret**: `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET`, ONE value, as the GitHub production secret (core-service) and in the MiConnect stack's `.env`, then the worker recreated ([MIGRATION](../../../infrastructure/MIGRATION.md)). Until both hold it every push is refused (401, error) and the page's reconciler completes the merges (warning).
- **The one-off repair**: the TWO merges completed before `1.8.3` (2026-11-26) have no MiConnect subject left; their three site jobs each are written once by hand under [the four conditions](../decisions/owner-decisions-of-2026-11-18.md). Until then the daily report says `jobless=2` at error.
- **The reading, in production** (dev and production share ONE MiConnect and dev holds no editor token): at the next Alumni sign-in of a marked duplicate, ONE `custom_alumni_merge` Event whose user is the target and the row closed `completedBy = push` with no reconciler warning. A manual merge is read on the admin page (search, reason counter, mode and reason on the open merge). Site jobs turn from UNREADY to done at the next daily `[ALUMNI_MERGE_SITE]` call (see the three site entries).

### P2 - Le Cercle: an Alumni duplicate's account is transferred to the real account, then erased

Merged on Le Cercle's `main` (!45); code lives there, the entry here by the ecosystem convention. Owed, by the lead: confirm the deploy (a backup first, migration 10 `ledger_transfer`), then the reading: the next `[ALUMNI_MERGE_SITE]` call turns its job from UNREADY to done; `bun run db:check` agrees the balances with the ledger. Two P3 follow-ups of the 2026-11-29 review: (1) the early `202` for a parked top-up delays one whose apply failed at sign-in to the NEXT sign-in; (2) in `erase` mode with an old parked row, skip the early `202` when the row is still filed under the re-sent subject and that account is closed. Canari's side of the same money path is closed by a production reading.

### P2 - MiGallery: an Alumni duplicate's account is transferred to the real account, then erased

Merged (#487, 2026-11-29) and deployed (v2.34.0, 2026-12-06). Owed, by the lead: the next `[ALUMNI_MERGE_SITE]` call turns its job from UNREADY to done (`outcome` on the admin page's site state) and the site's log carries `[ALUMNI_MERGE]` with the job id and subject prefixes only. The first real transfer to read is the 2026-11-26 duplicate holding a face enrolment: afterwards the real account holds the enrolment and its consent and the duplicate's row is gone.

### P2 - Sky: an Alumni duplicate's account is transferred to the real account, then erased

Merged (#195, 2026-11-29) and deployed (v1.5.0, 2026-12-03). Owed, by the lead: the next `[ALUMNI_MERGE_SITE]` call turns its job from UNREADY to done and the site's log carries `[ALUMNI_MERGE]`; until then Canari's jobs for it stay UNREADY (404), asked again daily, nothing lost.

### P3 - the first connection of an alumnus: what the 2026-12-11 pass left

What the first-connection pass ([texts](../infrastructure/miconnect-sign-in-paths.md#the-texts-of-the-first-connection)) did not do:

- Hide Canari's profile-photo invite when MiGallery refuses the person. NOT closable from Canari alone: the invite's server gate (`HelpSeenService.profilePhotoPromptEligible`) reads Canari's own profile, while MiGallery's refusal is `alumniGateAdmits` over MiConnect facts Canari does not store (posts, the cotisant read, the `acces-migallery` group); a promo-only guess would hide the invite from an alumnus the gallery lets in. Needs the handoff reader's facts (`MiconnectReaderClient`) behind one cached call, then a test per rule case of `libs/contracts/alumni-access.json`.
- The same texts in MiGallery, Sky and Le Cercle (their own repositories), and Alumnforce's SAML promo attribute.
- A push (not only the bell row) for `alumni_merge_done`: needs its native content key on Android and iOS (a sentence in each push table, [decision](../decisions/2026-12-11/the-merged-alumnus-is-told-by-an-in-app-notice-only.md)), so it ships with a pre-release read on both phones; `notification-category.ts` keeps `null` until then.

### P3 - the Alumni e-mail in the Canari directory

Owner, 2026-11-24: show a person's Alumni e-mail in the Canari directory, as the CAS school address is shown today (the school address stops working at graduation, the Alumni one stays). Not built: the e-mail must first be carried to Canari (no claim sends it yet, D46), declared in the register (M1) and the privacy policy.
