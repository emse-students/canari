//! THE DESKTOP KEY STORE IS A REAL ONE, ON EVERY DESKTOP OS (docs/wiki/desktop-app.md).
//!
//! keyring 3 has no default backend: a target whose features name none gets its in-memory MOCK, whose
//! `set_password` succeeds and whose next lookup finds nothing, so the MLS device key would be lost at
//! every launch. The backends are named by the vendored `tauri-plugin-keystore`'s target tables
//! (`windows-native`, the Linux Secret Service and kernel keyring; `apple-native` on macOS), and this
//! test reads which one this build actually got. It runs in the `src-tauri` step of CI on Linux, so
//! removing those features from the plugin fails there. It touches no secret service, so it needs no
//! desktop session. The mock reports `EntryOnly`; every real store reports more.

#![cfg(any(windows, target_os = "linux", target_os = "macos"))]

use keyring::credential::CredentialPersistence;

#[test]
fn the_default_keyring_backend_keeps_a_secret_beyond_its_entry() {
    let persistence = keyring::default::default_credential_builder().persistence();
    assert!(
        !matches!(persistence, CredentialPersistence::EntryOnly),
        "keyring fell back to its in-memory mock: a stored MLS key would be gone at the next lookup \
         (persistence EntryOnly); name a backend in the keystore plugin's target features"
    );
}
