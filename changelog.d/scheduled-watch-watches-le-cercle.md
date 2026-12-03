### Added - the scheduled monitor now watches Le Cercle (health, schema and latency)

Le Cercle stayed down 16 h on 2026-11-30 with nobody alerted. The 15-minute `upstream` job now asks `cercle.emse.fr/api/health` (`status: ok` plus a schema number, within 3 s) and the public `/menu` page (within 5 s), and reports through the same one-issue-per-incident path as production ([upstream-reachability](docs/wiki/infrastructure/upstream-reachability.md#le-cercle-is-watched-too-2026-12-03)).
