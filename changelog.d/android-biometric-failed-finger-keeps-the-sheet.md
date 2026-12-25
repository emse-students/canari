### Fixed - Android: a fingerprint not recognised at the unlock sheet no longer raises the PIN keypad

At the periodic biometric prompt, failing one finger then passing the next in the same sheet ended on the PIN keypad (the plugin answered "no key" on the first failed finger, which does not close the sheet). Only the sheet's final result now answers, so the second finger unlocks; a lockout or hardware error is its own typed outcome, never "empty keystore". See [auth](docs/wiki/frontend/modules/auth.md#how-often-the-sheet-comes-back---the-biometric-cadence-2026-09-28).
