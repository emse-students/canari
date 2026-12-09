### Changed - the image scan lets the authentik glibc advisory through, and the backlog follows 1.10.0

CVE-2026-136270 (glibc deb13u5 in the authentik image) is allowlisted as unreachable until authentik ships deb13u6; `1.9.1` and `1.9.2` leave the plan and `1.10.0` is held until everything in flight is ready ([decisions](docs/wiki/decisions/owner-decisions-of-2026-12-09.md)).
