# Last two web readings of 1.10.1 - the passing sign-in ended from Canari, and an upload over 8 MiB

Taken on dev (build `1.10.1-alpha.6`) on 2026-12-12 with the cross-client rig web seats only: one own Chrome seat on a scratch profile (the fictional test account `fifth`, through MiConnect's local password login, never the CAS) and one on a staff test profile. Index and closing rules: [readings-campaign-1-10-1](readings-campaign-1-10-1.md), [the owner's rules of 2026-12-12](decisions/2026-12-12/readings-the-owner-counts-as-done.md); the earlier passes: [web-final](device-readings-1-10-1-web-final.md), [web](device-readings-1-10-1-web.md). No production access, no phone, no emulator. Every dev write was a captioned fixture message in a test DM, deleted afterwards and read back (the page text holds none of the three markers).

## Verdicts

| entry | verdict | evidence |
| --- | --- | --- |
| reading-owed-authentik-2026-11-sign-ins (deleted) | PASS (item 2), rule (a) for the CAS half | With "Ordinateur de passage" ticked and a MiConnect password sign-in, the session held and `localStorage` carried the passing mark. "Fermer la session" then walked, polled every 40 ms: Canari page, the MiConnect invalidation sign-out flow (1.7 s), `/login?state=...` (2.4 s), the CAS logout page "Deconnexion reussie" (2.8 s). No page asked for anything on the way and `localStorage` was empty at the end. Back on `/login`, the main "Se connecter" landed on the MiConnect credential form: the account that left was NOT reopened silently. A real CAS identity cannot be signed in by the rig (rule (a)). The morning preflight: `scheduled.yml` shows the MiConnect production preflight green on its last real execution (the 2026-12-12 00:41Z scheduled run) and skipped on the runs since. The worker decode line and the Alumni first sign-in were closed by production evidence on 2026-12-12; Sky, MiGallery and Le Cercle are the owner's hand, already counted passed. |
| reading-owed-an-upload-over-8-mib-on-dev-crosses-a-release (deleted) | PASS (steps 1-2), rule (a) for step 3 | A 13.2 MB clip (35 s, 1280 px) became a 10,750,889-byte encrypted blob and was sent to a DM. The media-service dev log shows the resumable SESSION route, not the legacy chunk route: "Upload session ... opened ... 10750889 bytes in 11 part(s) of 1048576", then exactly ONE "Upload session ... completed". The bubble plays (readyState 4, duration 35 s, width 1280, currentTime advancing). A second send completed the same way. A throttled upload (40 KB/s) cancelled with "Annuler l'envoi" logged exactly ONE "Upload session ... cancelled" and the message left the DM. No ERROR or WARN line in any service over the 12-minute window, so no "Upload staging ... not removed" WARN. Step 3 (an upload crossing a release) needs a release or redeploy timed against a live upload: rule (a), counted done. |

Finding, not a defect: the entry's wording "`Chunk upload ... completed`" is obsolete for chat video. The web client reaches the session route; the legacy chunk routes (`/api/media/upload/chunk/*`) are reached only by the direct `encryptAndUpload` callers (editing a post to add new media, the calendar month media, a booking space poster, a comment picture). Production showed no such line in about 60 h with 0 errors, so the legacy route is also unused in practice. Not exercised here: the legacy route proper.

## Dev writes (undone)

Three captioned fixture messages in one DM between two fictional test accounts: `WEBLAST-8MIB-...` (kept as the played clip), `WEBLAST-CANCEL-...` (completed by accident, before the throttle was applied), `WEBLAST-CANCEL2-...` (cancelled). The first two were deleted through the bubble's "Supprimer" and confirm dialog; the page text was read back with none of the markers.

## Not taken

- The admin panel's `uploadStagingCount` (it needs an admin view): the dev log carried no staging WARN.
- The CAS-identity sign-in and the Alumni first sign-in: not reachable by the rig, closed by rule (a) and by production evidence.

Counts: 2 entries closed (authentik sign-ins, 8 MiB upload); 6 owed entries remain for the other sitting.
