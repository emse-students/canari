## P2 - Coherent campus backups: one design, archive encryption, a nightly restore test, one report

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Today each service grew its own backup, so the guarantees differ by service. One design for all of
them, decided 2026-12-03 ([decisions](../decisions/owner-decisions-of-2026-12-03.md)):

- **Where**: on campus only. No third-party cloud. Immich photos are NOT added (the mirror suffices).
- **Archive encryption**: every archive is encrypted at rest. Backup passwords stay on the servers for
  now (owner, 2026-12-03); moving them off is a later decision.
- **A nightly restore test**: each service's latest archive is restored into a scratch target and
  checked (row counts, a sentinel), so a backup is believed because it restored, not because it was
  written ([testing-methodology](../testing-methodology.md)).
- **One unified report**: `backup-report.sh` is the one place that says, per service, when the last
  good archive was made, whether it is encrypted, and when it last restored. It already covers Le
  Cercle's offsite copy (fixed 2026-12-03, #4404); the rest join it.

Related: [the map of every backup and its reader](../infrastructure/every-backup-and-who-holds-its-copy.md).
Host names and routes stay in the private operations notes; none belongs here.
