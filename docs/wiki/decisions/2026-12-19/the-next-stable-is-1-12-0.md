# The next stable is numbered 1.12.0, and every plan tier shifts

Owner, 2026-12-19. Charter principle 7 (simplicity), [principes](../../../principes.md).

`main` already carries 1.12.0 features: the Calendrier, the minesweeper achievements on the profile, backdrops on
every page and VSS slice 3b (off). The reliable-notification fixes come on top. What the roadmap called `1.12.0`
(VSS switched on, voice transcription, view-as-member) becomes `1.12.1`, about Jan 2, and each later tier
shifts by one: `TIERS` is `1.12.0`, `1.12.1`, `1.12.2`, `1.12.3`. Every `target:` line of
[backlog.d](../../backlog.d/README.md) moved one step, the last tier first so nothing collided; the readings that
gated `1.11.3` gate `1.12.0` (gate 9). The iOS wake reading's guard (it must gate the FIRST stable that turns
WP-W5 on) followed the shift through `TIERS[0]`, then ended when the reading was taken the same day.
Alphas already cut (`1.11.3-alpha.N`) keep their names; the in-app news is `whats-new-1-12-0` and
`whats-new-1-11-3` stays on the help-id allowlist for the alpha testers. The manifests moved to
`1.12.0-alpha.1` in the same pull request (`guideNews.test` ties the news id to `package.json`; the release's
bump step is a no-op on a matching version). Logged in the [roadmap](../../roadmap.md).
