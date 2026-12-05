## The owner's decisions of 2026-11-29 and 2026-11-30

Recorded so no question answered here is asked again. Most were given during the night of
2026-11-29 to 2026-11-30, after which the owner granted full autonomy (item 2).

1. **The owner speaks through the lead agent only** (owner, 2026-11-29: *"je vais passer exclusivement par
   [la session principale] pour la suite. [Elle] fait foi."*). The mail chantier's own session stopped
   that day and its work passed to the lead; a decision the lead relays as the owner's IS the owner's,
   and another session acts on it without asking again.

2. **Full autonomy, and no questions** (owner, 2026-11-30, about 01:35: *"autonomie complète. Ne pose pas de
   question."*). The lead puts no question to the owner: a reversible choice is taken by the lead and
   written to the wiki with its reason; an irreversible one is parked in
   [open-questions](../open-questions.md). The standing limits of the absence rules
   ([durable-rules](../durable-rules.md#release-and-ci---cicd)) are unchanged.

3. **`school_mail` reaches production with the `1.8.4` stable, not by a manual blueprint apply** (owner,
   2026-11-29/30). Until then one dev account's mail class was set by hand for testing, on dev only.

4. **MiConnect's cache settings are applied by the release path, and a stable without them is refused**
   (owner, 2026-11-29/30). `AUTHENTIK_CACHE__TIMEOUT_FLOWS=0` and `AUTHENTIK_CACHE__TIMEOUT_POLICIES=0` are
   written by the release runner BEFORE the blueprints are applied, and a gate refuses the stable when
   they are missing - checked by the daily drift job and the preflight too. A setting a release needs is
   carried by the release, never by a hand step it hopes was done.

5. **Live MiConnect drift is absorbed into the repository's blueprints before any apply** (owner,
   2026-11-29/30): what was changed by hand on the live instance is written into the blueprints first, so
   an apply never silently reverts it. A drift whose meaning is unclear, or that touches authentication
   or security, BLOCKS the stable and is reported instead of absorbed.

6. **The three flow titles set by hand go into the configuration, if they are still used** (owner,
   2026-11-29/30); an unused one is dropped rather than carried.

7. **Apple's notification-filtering entitlement is to be REQUESTED, for two cases** (owner, 2026-11-30),
   reversing N1 of 2026-11-04: a campus trend for a post this device already displayed
   ([decision 5 of 2026-11-24](owner-decisions-of-2026-11-24.md)), and a push that is stale once
   decrypted (a message already read elsewhere). The request is not sent yet; iOS behaves as today until
   Apple grants it ([content-free-push](../protocols/content-free-push.md), N1). Charter principle 3,
   *your attention is not for sale* ([principes](../../principes.md)): a notification about something
   the member has already seen is attention taken for nothing.

8. **`1.8.4` ships through an `alpha.4` carrying #4276, #4279 and #4280 (with #4278)** (owner,
   2026-11-29/30), and its stable is cut once both phones have read that alpha.

9. **Two unused Cloudflare account tokens were deleted** (owner, 2026-11-29/30), after each was shown
   unused.

10. **A MiConnect application created by hand on 2026-11-29 (a game of the student office) is KEPT**
    (LEAD, 2026-11-30, taken on the owner's yes to keeping it): it is absorbed into the blueprints as it
    runs on production, per item 5 (slug `jeu-bde`, provider `miconnect-jeu-bde`); its client secret is
    not named there, like every provider's - authentik generated it and no apply rotates it. Every account may sign in to it; it
    receives the member's real e-mail address and its refresh tokens last 30 days - recorded as a
    recipient in [register M1](../compliance/register-of-processing.md) and named by `/legal/miconnect`
    (item 11).

11. **The Jeu BDE is a MATERIAL change of the MiConnect terms, folded into the `1.8.4` re-acceptance** (LEAD,
    2026-11-30, under the owner's full-autonomy grant of item 2; reversible). Sending the member's REAL e-mail
    address to a new recipient is a new disclosure, not a minor revision under the reading of
    [2026-11-27](owner-decisions-of-2026-11-27.md) item 3. Since the `1.8.4` stable already asks every account
    once (the version moved to `2026-11-29` on `main` while production still reads `2026-11-24`), the version
    becomes `2026-11-30` everywhere it is written, so members accept ONE text that includes it and nobody is
    asked twice. Charter principle 1 ([principes](../../principes.md)): a person learns where their address goes
    before it goes there.

12. **The offline rule** (owner, 2026-11-30: *"tout ce qui peut se faire hors ligne dans Canari doit pouvoir se
    faire hors ligne. L'app hors ligne doit être parfaitement utilisable, sauf que tout ce qui a besoin
    d'internet est mis en attente."*). Every action that can finish later is queued durably, every one that
    cannot says so before the tap, and a screen opens on what the device has. The audit, the fixes and the
    versions that carry the rest are in [offline](../offline.md); the durable line is in
    [durable-rules](../durable-rules.md#offline---offline). Charter principle 2, *the essential is never
    lost* ([principes](../../principes.md)): what a member typed is never lost to a lost network or a kill.

13. **Ranked Minesweeper is playable offline, and a late win is accepted** (owner, 2026-11-30). A weaker
    anti-cheat was accepted knowingly, in exchange for a game that never refuses to start; the change is
    PR #4326.

14. **School mail may be kept on the device** (owner, 2026-11-30). An ENCRYPTED copy of the latest ~50 mails
    per folder, plus drafts and pending sends, sealed under the device key like the remembered password and
    erased at sign-out and at account deletion. The first piece is built: what is being typed is kept sealed
    (`lib/mail/mailLocalDraft.ts`); the mail copy and the queued send were built on 2026-12-05
    ([mail-client](../mail-client.md) D13 and D14, [offline](../offline.md)). It extends D8 of [mail-client](../mail-client.md) (the allowlist a closed
    account erases) to these keys, and to nothing else.

15. **The web stays an online client** (owner, 2026-11-30): there is NO service worker, and the offline
    rule of item 12 applies to the native apps, which embed the frontend. The web service worker (WP-W6 of
    [offline-and-weak-network](../frontend/offline-and-weak-network.md)) is declined. **Item 12 supersedes the
    words "no offline queue is added" of 2026-10-15** in [posts](../frontend/modules/posts.md), edited to say so.
