## P2 - the other native entry points of a push still answer a bare boolean, so Kotlin cannot say why one failed

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The Welcome join answers `joined` / `failed:<cause>:<prospect>` since 2026-11-28, and a killed app's Rust lines now reach logcat ([mobile](../frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)). The other `Java_fr_emse_canari_*` entry points of `lib.rs` that answer a plain boolean leave their Kotlin caller with a bare "failed" and the cause only in the Rust line: give each the same closed, typed answer (a contract file read by the Rust and the Kotlin tests, as `libs/contracts/background-join-answer.cases.json` is), so a failure is a named case logged at its own level and "the state already holds it" is never an error. Origin: the 2026-11-17 reading ([device-verification](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha9-both-phones-and-the-rig)).
