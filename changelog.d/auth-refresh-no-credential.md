### Fixed - no refresh is sent where only a carried credential can exist and none is held, and an unreadable credential file is no longer read as a sign-out

On iOS and a `tauri.localhost` shell against a plain-HTTP API, a resume or push-wake refresh with a provably empty credential store ends locally as the 401 would have. A file that cannot be read (a push before the first unlock) is told apart from an absent one by a native probe: no verdict, and the store is never opened or saved over it ([sessions](docs/wiki/sessions.md#the-credential-a-client-carries-itself)).
