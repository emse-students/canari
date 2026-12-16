# The next stable is numbered 1.11.0, and every plan tier shifts

Owner, 2026-12-15. Charter principle 7 (simplicity), [principes](../../../principes.md).

The next stable was to bring a new feature (CanaQuiz), so the minor moves - CanaQuiz itself then stayed
closed in production ([decision](canaquiz-stays-closed-in-1-11-0.md)): the release that was going to be
`1.10.3` is `1.11.0`, and the pre-releases continue as `v1.11.0-alpha.N`. Alphas already cut
(`1.10.3-alpha.N`) are history and keep their names.

Every tier shifts, the last one first so nothing collides: `1.11.0` -> `1.12.0` (carte redesign,
keyset cursor, video trim, push W7 retire), then `1.10.5` -> `1.11.2`, `1.10.4` -> `1.11.1`,
`1.10.3` -> `1.11.0`. Applied to every `target:` line of [backlog.d](../../backlog.d/README.md), to
`TIERS` in `tools/backlog-plan/plan.mjs` and to the prose that names a tier as a plan. Three entry
FILE names still carry the old numbers (`push-payloads-1-10-4-...`, `push-payloads-1-10-5-...`,
`sealed-community-state-server-and-held-migration-1-10-5`): kept, a rename would break every link.
The in-app what's-new was renamed `whatsNew1110.ts`, id `whats-new-1-11-0`, the same day (the version
bump to `1.11.0-alpha.1` made `guideNews.test` refuse the old id; `whats-new-1-10-3` stays on the
help-id allowlist for the alpha testers' clients); the text shipped under `1.11.0` is `store/whats-new.txt`. Logged in the
[roadmap](../../roadmap.md).
