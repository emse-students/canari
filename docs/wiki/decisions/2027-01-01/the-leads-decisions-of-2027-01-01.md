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
