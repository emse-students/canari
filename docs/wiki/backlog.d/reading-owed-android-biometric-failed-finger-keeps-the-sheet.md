## P2 - Reading owed - Android: a failed finger at the biometric sheet does not raise the PIN keypad

target: 1.12.4

reading-bucket: D
reading-when: next-alpha
reading-procedure: On the Mi 9T, with biometric unlock on and the cadence due (or "every launch"), cold-start the app. At the system sheet fail one finger on purpose (wrong finger), then pass with the enrolled one, in the same sheet. The app unlocks and MLS initialises: NO PIN keypad, and the log has `getKeyBytes: finger not recognised - sheet stays open` then a normal `Initialising MLS (biometric keystore path)` with no `keystore_empty`. Then cancel the sheet: the keypad shows with `biometric_dismissed` (not `keystore_empty`). PASS deletes this entry. A `keystore_empty` after a passed finger means the plugin still answers early: read the `[KEYSTORE] read_device_key refused` line for its `rejection_code`.

Why: `KeystorePlugin.getKeyBytes` rejected the call in `onAuthenticationFailed`, which is not terminal; Rust read the untyped rejection as an empty keystore ([auth](../frontend/modules/auth.md)). The decision is JVM-tested (`SheetReadTest`) and the plugin only compiled in CI; nothing proves the sheet behaviour on hardware but this reading.
