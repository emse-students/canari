## The MLS guide link in Settings, and one MLS client in a SharedWorker

target: 1.10.3

The owner's read of the guide is dropped (owner-hand readings are considered passed, 2026-12-07, see
[the closures](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md)). Two items remain:

- **Owed: the link** "Comprendre le chiffrement" in Settings
  ([decisions](../decisions/owner-decisions-of-2026-11-19.md)). Not small: no in-app page for the guide
  exists, only [chiffrement-et-historique](../../user-guide/chiffrement-et-historique.md) (173 lines of
  French); the page must be rendered in French and English through Paraglide, following the pattern of
  `settings/principes`.
- **One MLS client in a SharedWorker** - decided 2026-08-17: [mls-wasm](../frontend/mls-wasm.md#one-mls-client-in-a-sharedworker---decided-2026-08-17-not-scheduled).
