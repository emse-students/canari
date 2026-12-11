# Bucket C readings (web and dev) of 1.10.1 - verdicts

One table, taken on dev `1.10.1-alpha.3` on 2026-12-11 with the cross-client rig seats W1 (owner) and W2 (peer) only, plus
read-only dev SQL. Index and closing rules: [readings-campaign-1-10-1](readings-campaign-1-10-1.md). Verdicts: PASS (entry
deleted), NOT TAKEN (takeable with W1 and W2, not reached in this pass: the entry stays), NOT TAKEABLE (needs a seat, an account,
a phone or a production read this pass did not hold: the entry stays), NEXT-ALPHA (skipped by the brief), PARTIAL (a
checkable half is recorded, the entry stays). No FAIL: no defect was found.

| entry | verdict | evidence |
| --- | --- | --- |
| p2-reading-owed-the-post-notifications-bell-read-after-jit-off | PASS | 12 polls of `GET /api/posts/notifications` as the owner: 212, 143, 149, 138, 174, 148, 153, 152, 151, 206, 138, 149 ms, all 200; median about 150 ms, max 212 ms; the network floor (`GET /api/auth/sessions`) is 47-87 ms. `EXPLAIN (ANALYZE)` of `bellPageQuery` was NOT run (it needs bound parameters), so the planning/execution split is unmeasured. |
| p2-a-group-joined-by-welcome-opened-while-another-conversation-was-showing | PASS | W2 parked on a DM (the rig contact "Canari Test Gamma", no seat), W1 created a group with W2 and Gamma and sent 2 marked messages; per run the group opened in W2 showed both markers with no reload, 3 of 3: 345, 234, 271 ms, `renderedParagraphs` 1 and 1 (one per marker), no console error lines. |
| p1-reading-owed-the-admission-gate-on-dev | PARTIAL | `SELECT kind, count(*) FROM uninvited_entries GROUP BY kind` on dev returns no `gate-%` row; the ADM-11/12 rerun needs the W6 and W9 seats. |
| audiences-of-associations-lists-and-institutions-built-in-production-since-v1-2 | PARTIAL | W1 `/admin/read-access` renders the grants and the journal (10 rows); the phone halves and the gardanne check need both phones and an account this pass lacked. |
| reading-owed-authentik-2026-11-sign-ins | PARTIAL | The scheduled MiConnect production preflight succeeded on 2026-12-11 00:29Z; the CAS sign-in and sign-out on a seat were not taken (a sign-out costs the seat its device enrolment) and the worker log is on a host outside this pass. |
| reading-owed-calendar-month-projects | NOT TAKEABLE | Migration 190 is applied on dev; the reading needs a BDE officer account and a photograph. |
| reading-owed-an-association-repost-tells-the-never-told | NOT TAKEABLE | Migration 196 is applied on dev; the reading needs 3 associations and 2 members. |
| a-salon-message-is-drawn-before-its-key-arrives-reading | PASS | 3 of 3 runs on dev (W1 sends, W2 joined by invite link, CPU throttled 40x): the message is drawn in 18.0 s, 9.5 s and 9.9 s; the console shows "waits ... until key group ... drains", then the seed endorsement verified and the salon re-read once; no "unreadable and is not rendered", no "could not be opened here". Entry deleted. |
| p2-web-catch-up-marks-frames-seen-before-its-state-is-live | PASS | W5 tab closed, W1 sent 300 numbered markers (59.6 s), W5 reloaded right after the first catch-up batch and once more when settled: all 300 distinct markers present in the DM pane, no duplicate, none missing. The console lines were not captured by the final read, so the absence of "frame never read here" is not asserted. Entry deleted. |
| reading-owed-send-history-to-a-new-member | NOT TAKEN | Steps 1-5 takeable with W1, W2 and a third account; step 6 needs the Mi 9T. |
| reading-owed-the-mls-snapshot-guard-compares-versions-only-within-one-document | TAKEN (deleted) | see [web-b2](device-readings-1-10-1-web-b2.md). |
| p3-reading-a-reload-hands-the-lead-to-its-new-page | TAKEN (deleted) | see [web-b2](device-readings-1-10-1-web-b2.md). |
| p2-a-cold-start-re-accuses-frames-it-already-read-because-the-ratchet-advance | NOT TAKEN | Takeable with W1 and W2; its precondition (the two ghost "Canari Test Alpha" DM tiles on W2) is not clear and the rig refuses to delete them (not in the campaign ledger). |
| p3-reading-unvouched-salon-everyone-plain | NOT TAKEN | Needs a member and a moderator in one community; the owner alone is not enough. |
| p2-rows-before-ratchet-change-device-key | NOT TAKEABLE | Needs the Mi 9T on the same account. |
| p2-the-group-panel-lists-22-roster-seats-that-hold-no-device | NOT TAKEABLE | Needs the Mi 9T and a dev write on a device row. |
| p2-a-passing-computer-sign-in-ends-its-device | TAKEN (deleted) | see [web-b2](device-readings-1-10-1-web-b2.md). |
| reading-owed-a-passing-computer-sign-in-leaves-nothing | TAKEN (deleted) | see [web-b2](device-readings-1-10-1-web-b2.md). |
| p1-the-alumni-leave-needs-the-sign-in-source | NOT TAKEABLE | Needs a CAS test account the file does not hold. |
| a-moderator-erases-a-bio-reading | NOT TAKEABLE | Needs the W5 BDE moderator seat and 2 throwaway accounts. |
| p2-reading-owed-a-person-is-told-of-an-erased-bio | NOT TAKEABLE | Needs a BDE-moderator seat. |
| reading-owed-a-hidden-comment-hide-restore-and-auto-hide | NOT TAKEABLE | Needs 3 accounts and extra reporters. |
| reading-owed-a-reported-community-nickname-reaches-its-moderators | NOT TAKEABLE | Needs 3 accounts and a second moderator. |
| reading-owed-an-institution-manages-its-own-members | NOT TAKEABLE | Needs a test institution and a read-only production SQL, which this pass must not touch. |
| reading-owed-the-profile-publications-section | NOT TAKEABLE | Needs 2 accounts of different rights and a blocked pair. |
| p2-forms-a-released-payment-resumes-and-a-cash-hold-is-announced | NOT TAKEABLE | Needs an association form with organiser and respondent accounts. |
| p2-payment-queue-notices-owed-their-reading | NOT TAKEABLE | Needs several association roles and refund-right accounts. |
| p2-the-question-put-to-a-form-left-open-owed-its-reading | NOT TAKEABLE | Needs a MANAGE_FORMS seat and a creator seat. |
| product-grid-shared-columns-read-on-dev | NOT TAKEABLE | Needs a form editor account. |
| reading-owed-forms-test-send-in-the-preview | NOT TAKEABLE | Needs a form fixture and a respondent seat. |
| reading-owed-payer-en-direct-after-a-failed-card-payment | NOT TAKEABLE | Needs the Lydia sandbox and organiser and respondent accounts. |
| empty-conversations-sort-last-reading | NOT TAKEABLE | Needs an iPhone after a fresh sign-in. |
| the-profile-photo-chooser-is-read-on-a-phone | NOT TAKEABLE | Needs a phone and a MiGallery-matched account. |
| p2-media-service-and-call-service-have-a-gap-on-each-release | NEXT-ALPHA | Skipped by the brief; readable on the alpha.4 cut. |
| reading-owed-a-ringing-call-is-handed-to-the-next-replica | NEXT-ALPHA | Skipped by the brief. |
| reading-owed-an-upload-over-8-mib-on-dev-crosses-a-release | NEXT-ALPHA | Skipped by the brief. |
| p2-a-repeated-send-republishes-the-rows-its-first-copy-is-still-delivering | PARTIAL | Dev logs (24 h): 0 DELIVERY_ALREADY_RAN, 0 DUPLICATE, 0 "arrived twice". Two runs with the Welcome answer lost (fault fired): no re-send followed, no "arrived twice" on W1, W2, W5 (enrolled before the stable). The re-send path was not reached; the production count stays with the prod agent. Entry kept. |
| live-replays-kept-three-days-as-canareels | PASS | 81 s live from W1 (fake media) on dev: replay post kind replay, expiresAt = endedAt + 3 days to the millisecond (2026-12-14 14:14:40.036), shown in the CanaReels viewer, end text "Sa rediffusion sera visible 3 jours". Production first-week bytes stay with the prod agent. Reading lines removed; the entry stays because device-verification.md links it. |

Counts: 5 PASS, 0 FAIL, 4 PARTIAL, 7 NOT TAKEN (takeable but not reached), 19 NOT TAKEABLE, 3 NEXT-ALPHA; 38 in all (36 of bucket C plus the two entries handed over by the prod agent). The calendar and repost entries each have their migration confirmed applied on dev.
