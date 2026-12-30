# VSS: switched on in production with 1.12.1, with no scheme (2026-12-19)

**Charter**: principle 6 (kindness first: everyone can report) and principle 1 (every piece of data we
keep is declared), [principes](../../../principes.md). Owner decision, relayed by the lead session,
recorded so it is not asked again.

**`VSS_ENABLED` is `true` on production from `1.12.1`, and no scheme is created with it.** Nothing shows
until an administrator creates one: no menu entry leads to `/vss`, the list of schemes is empty, and a
deposit needs a scheme. The owner creates the school's scheme himself later, with the real salaried
referent as its root.

- Why now: the switch ships on its own release, apart from the day a real scheme opens, so that day
  changes no code and no deployment.
- What it does not open: real dossiers still need a scheme whose root's fingerprint ships in an app
  release ([why](../../protocols/vss-dossiers.md#the-referent-chain)); a demonstration scheme accepts
  only fictional deposits.
- What the switch-on carries: the routes answer on `FRONTEND_URL`'s host alone
  (`VssEnabledGuard`), and the privacy policy's paragraph, the public face of register row C42.
- An old link to the legacy name does not land on a bare 404: the shared host's virtual host for
  that name serves `/api/`, `/.well-known/` and the assets, and answers every other path, `/vss`
  included, with a 301 to the same path on `canari.emse.fr` (its `location /` block, outside this
  repository). Measured on 2026-12-19 with one request: `https://canari-emse.fr/vss` answered `301`
  to `https://canari.emse.fr/vss`, which answered `200`.
- What stays owed before the first real scheme is in
  [the backlog entry](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks).
- Applied by: `infrastructure/deploy/env-manifest.tsv` (`VSS_ENABLED`, `literal:true` on both estates).

**Read on dev, `1.12.1-alpha.1` (2026-12-19):** `/api/public/vss/dispositifs` answers `200` on
dev.canari-emse.fr, and `404` on dev's loopback with `Host: canari-emse.fr` or `Host: canari.emse.fr`.
The production half is one request after the stable deploys ([the scheme's entry](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
