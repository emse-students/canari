## P3 - the Debian trixie base for the two Rust runtimes, and one MiConnect hardening still to do

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Left open by the owner's answers of 2026-10-23 ([decisions](../decisions/decided-by-the-user-on-2026-10-23-bookings-redesign-sharing-reels-calls.md)): (1) the two Rust runtimes still build `FROM debian:bookworm-slim`; the target is the Debian trixie base (the non-root half of the containers lot is done, [backlog](p3-two-service-images-still-run-as-root.md)). (2) Under MiConnect, impersonation is to be disabled; it is not visible in `infrastructure/authentik/`, so the first step is to state where it is set. (The profile-editor token's half - restricted to non-admin accounts - is built for `1.8.1`: its one write path refuses a superuser account, [authentik](../infrastructure/authentik.md#the-profile-editors-one-write-path-181).)
