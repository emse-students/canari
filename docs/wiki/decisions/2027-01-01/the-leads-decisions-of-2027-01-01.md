# The lead's decisions of 2027-01-01, during the owner's absence: four held drops approved, the Mi 9T measurements in one pass, two design reviews, one item dropped

Charter principles 2 (the essential is never lost) and 7 (simplicity), [principes](../../../principes.md). Every decision here was taken by the lead during the owner's absence, under the [2026-11-03 delegation](../owner-decisions-of-2026-11-03-evening.md) and the rule that a reversible choice takes the recommended option and is written down. The owner confirms or amends each on his return.

1. **The four held drops of stage two are approved** (core 060, chat-delivery 250, social 272 and 273), after an
   adversarial Opus review that found no blocker. Their lines are in `infrastructure/migration-approvals.txt`; they run
   on dev through the `1.12.6` pre-release, with their backups, then reach production only through the `1.12.6` stable
   ([held](../../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)). The review's reminder: until
   [the rollback floor](../../backlog.d/p2-deploy-refuses-a-tag-older-than-the-rollback-floor.md) is enforced, a manual
   rollback to `1.12.4` or older breaks against the new schema; "the last good release" means `1.12.5`.
2. **The Mi 9T performance measurements run in one pass on `1.12.6-alpha.1`**: the spent key-package 200s, the restore
   replay breakdown, the long main-thread stall, the call chunk split and the sealed search index rebuild. They are
   what the code left in [repeated-reads](../../backlog.d/repeated-reads-of-the-same-answer.md) and
   [boot-render](../../backlog.d/boot-render-and-load-performance.md) waits on.
3. **Two designs go to a deep review before any build**: WP-W3 `localReady`
   ([slow-and-weak-links](../../backlog.d/slow-and-weak-links.md)), and whether the distribution-group roster version
   may persist across a reload, with the restore replay's per-group barrier.
4. **The "restore a copy larger than 8 MiB" item is dropped** from
   [media-retention](../../backlog.d/media-retention-reclaim-and-legacy.md): it has no design and no user asked for it;
   the surface a multi-request copy route adds is not worth it for the end-of-January close. The removal of the
   `media_meta` volume is a host deletion, not reversible, so it keeps waiting for the owner, as the entry says.
5. **The deep review's verdicts on item 3** (2027-01-01):
   - **WP-W3 `localReady`: approved with changes, not yet buildable.** The design must first name every exit of the
     phase (wipe, a login failed after going live, teardown, session expired, a failed MLS init as its own terminal
     state) and drop the list before the store closes; guard the one local write with a session ticket; list every
     removal the old clear-and-rebuild did by omission and the verdict that now covers it; and show that the composer's
     enqueue path needs nothing from the MLS client. The design page is amended first, then built
     ([design](../../frontend/local-ready-boot-design.md)).
   - **Persisting the roster version across a reload: refused as asked.** The version does not cover a device revoked
     while its member stays, so a skipped pass would keep a revoked leaf receiving community keys. It becomes
     acceptable only if the revocation question is answered on every process start, the record lives inside the sealed
     MLS checkpoint, it is keyed by account, device and identity incarnation, and the versions route is not cached.
   - **A per-group barrier for the restore replay: approved with changes.** It must also wait for that group's open
     catch-up sessions, pull when the mailbox is not yet listed on this link, refuse rather than hang without an inbound
     pipeline, and the paths by which one group's frame changes another must be listed first
     ([boot-render](../../backlog.d/boot-render-and-load-performance.md)).

## Added by the backlog audit of 2027-01-01 (lead notes, owner absent, reversible, recommended option taken)

6. **Le Cercle and Sky get archive encryption and a restore test as pull requests in their own repositories**, modelled on Canari's `encrypt-offsite.sh` and `restore-test.sh`; Sky reuses Canari's backup public key (one holder). The Sky/NAS half of `backup-report.sh` waits for host values passed as environment variables on the cron line (no host in the repository). Entry: [backups](../../backlog.d/backups-retention-and-gdpr.md).
7. **`group_calls_mode` and the answer-unlock columns stay two separate held migrations** ([drop entries](../../backlog.d/drop-group-calls-mode-column.md)).
8. **MiGallery notices: the switches go on on dev first (readings 3 and 4), on production after the stable that carries them** ([entry](../../backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md)).
9. **Camera added mid-call is one renegotiation of the existing push; the relay's "reconnecting" signal is the `connectionState` of the one relay connection** ([calls](../../frontend/modules/calls-group-relay.md)).
10. **No client-side seal counter**: seals are counted by the harness and the device log only (charter principle 3). Read 2027-01-01: the weekly `seal-count` run found 0 seal lines over 168 h in production, which by its own note proves nothing about the devices.
11. **Forms and Lydia**: the lead takes the cashier measurement on Lydia's homologation (see the owner's answers of the same day), then the read-before-add is built (typed 409, fail closed on unreadable). **Owed writes**: item (c), per-device presence by a socket push of the account's own devices, is built; RM-8 goes to a deep review first, target 1.12.7. **Frontend hygiene item 5** (the request-path WebKit `UnknownError`) is not built speculatively. **Server hardening**: the poster `layout` object-form removal gets its own entry tied to legacy-compatibility. **Social spaces**: the migration 273 paragraph becomes "the production read only".
12. **Readings taken on 2027-01-01 (Mi 9T and dev):** on `1.12.6-alpha.2`, PASS for the post viewer (a lone picture and video, the rail save and information, the card zone), RC-8 steps 1 and 2, section backdrops on versus off (janky 4.5-5.5 % against 3.4-4.0 %, median 19 ms, a short thread), the voice kit server half (8 files answer 200, sizes match), no "Transcrire" on the Mi 9T, the brainstorm flow; boot `am start` 282-297 ms and feed pill 3.4-4.1 s. FAIL: CanaQuiz host page (fixed since, PASS on alpha.3), CanaQuiz load, RC-8 step 4. On `1.12.6-alpha.3`: RC-8 step 4 still FAILS after #5615 (kills at 0.3, 0.9 and 3 s lose the take), CanaQuiz host page PASS, CanaQuiz load 50 players p95 7.00 s and 100 players p95 9.99 s with 2 failures (over the 2 s bar). BLOCKED: the multi-picture fixture, the audience-changed row, RC-8 steps 3 and 5, the occurrence editor (the bench seat on dev is the lead's), CanaQuiz images, pin and projector, media retention (needs the switch flips), repeated reads (needs a debug build), weak links, and the restored-notice marker and own-device wait (need a second enrolled web device and a console).
13. **Access tokens:** ES256 is live in production since `v1.12.5` deployed on 2027-01-01 (00:26Z); the HS256 window removal date is **2027-01-08**. **Transcription reading 2** (no "Transcrire" on a fresh voice note) PASSED on 2026-12-31 on alpha.6. **Desktop:** a macOS signing failure is not a capacity failure and is not covered by the stable exception; its state is on the desktop entry.
