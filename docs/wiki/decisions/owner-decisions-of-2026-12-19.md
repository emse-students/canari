# The owner's decisions of 2026-12-19: the next stable is 1.12.0, the rulesets, the MiTV originals

Recorded so no question answered here is asked again. Charter principle 7 (simplicity), [principes](../../principes.md).

1. **The next stable is `1.12.0`, not `1.11.3`.** `main` already carries 1.12.0 features: the Calendrier,
   the minesweeper achievements on the profile, backdrops on every page and VSS slice 3b (off). The
   reliable-notification fixes come on top. What the roadmap called `1.12.0` (VSS switched on, voice
   transcription, view-as-member) becomes `1.12.1`, about Jan 2, and each later tier shifts by one:
   `TIERS` is `1.12.0`, `1.12.1`, `1.12.2`, `1.12.3`. Every `target:` line of
   [backlog.d](../backlog.d/README.md) moved one step, the last tier first so nothing collided
   (`1.12.2` -> `1.12.3`, `1.12.1` -> `1.12.2`, `1.12.0` -> `1.12.1`, `1.11.3` -> `1.12.0`); the readings
   that gated `1.11.3` gate `1.12.0` (gate 9). The iOS wake reading keeps its guard: it must gate the FIRST
   stable that turns WP-W5 on, now `1.12.0` (the test reads `TIERS[0]`, so it followed the shift).
   Alphas already cut (`1.11.3-alpha.N`) keep their names; the in-app news is `whats-new-1-12-0`
   and `whats-new-1-11-3` stays on the help-id allowlist for the alpha testers. Logged in the
   [roadmap](../roadmap.md).
2. **The lead may create the release-branch and tag rulesets and the `automerge-app` environment** (owner
   authorisation), done 2026-12-19.
3. **MiTV archive originals are not imported for now** (the Yearbook's seven missing photos from the old
   Drive archives stay a list); the search continues through the whole Drive.

Follow-ups taken the same day under the lead: the manifests moved to `1.12.0-alpha.1` in the same pull
request (`guideNews.test` ties the news id to `package.json`; the release's bump step is a no-op on a
matching version), the iPhone envelope-wake reading was read PASS on `1.11.3-alpha.2` (step 8 passed
under the 2026-12-07 rule) and deleted with its guard test, and the background-listing reading was
closed on the web proof ([offline-and-weak-network](../frontend/offline-and-weak-network.md)).
