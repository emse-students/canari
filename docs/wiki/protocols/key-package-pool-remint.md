# Key-package pool: the pre-capability remint

Split from [key-package-pool](key-package-pool.md) to keep that page inside its word budget.

**A second purge trigger: the pre-capability pool (2026-12-26).** Besides the `NoMatchingKeyPackage`
storm, `reconcilePublishedKeyPackages` now ends in `remintLegacyOneTimePool`: when a prekey the SERVER
still lists lacks the conversation-kind type 0xF1CA in its leaf capabilities (read from the package's
own bytes through `keyPackageListsConversationKind`), it runs `republishKeyMaterial` once, so the
purge-then-forget path above retires the pool and a fresh one is minted. It is idempotent by
construction (the server lists none afterwards) and validates a package once per session (a current
one is cached by id). A debounced republish is logged as such and the next connection decides again.
Why and when it goes: [the entry](../backlog.d/dm-marker-signed-in-the-group-context.md),
[legacy-compatibility](../legacy-compatibility.md#2026-12-26---groups-marked-with-the-conversation-kind-are-held-back-until-every-client-advertises-the-capability).

## The empty device key is a value (2026-12-31)

The remint once returned early when the held device key was empty. Biometric unlock on Android and iOS holds `''` in the WebView on purpose (the native layer resolves the key from the keystore), so the remint never ran on the apps: 21 warnings in six days on one phone, 54/54 legacy packages every connection. The guard is gone; `''` is passed to `republishKeyMaterial` like `externalJoin` does, and like the `NoMatchingKeyPackage` republish (`setupMessageHandler.ts`, `republishKeyMaterial(deps.deviceKey())`) already does on every biometric phone. The native mint seals under the session key, never its argument (pinned in `TauriMlsService.keyPackageCheckpoint.test.ts`). Native devices now remint at their next connection, which matters because the server stops serving legacy-format prekeys after the 1.12.5 stable: a device that never reminted would have been left with an empty pool.
