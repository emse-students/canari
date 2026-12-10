## P3 - Reading owed - a dismissed biometric sheet is logged as `biometric_dismissed`, on both phones (1.8.3)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

The plugins (Kotlin `KeystorePlugin.kt`, Swift `KeystorePlugin.swift`) now reject a dismissed sheet with the code `PROMPT_DISMISSED`, read in `keystore_bridge.rs`; compiled and unit-tested only ([auth](../frontend/modules/auth.md)). Reading on the Mi 9T and the iPhone 12: raise the biometric sheet at launch and dismiss it (cancel / the negative button; on iOS cancel Face ID). The in-app log must carry `[INIT] Login did not complete (biometric_dismissed)` and `[KEYSTORE] the biometric sheet was dismissed`, NOT `keystore_empty`, and the PIN keypad must show. A wrong finger (non-final attempt) is unchanged. Also confirm the Swift `invoke.reject(_, code:)` call compiles in the iOS build.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** It needs a launch (a cold start) to raise the sheet, which the lane may not trigger on this build.
