### Fixed - a reinstall no longer leaves a second push row naming the same token

A reinstall or device-key reset mints a new `deviceId`; the old row of the same account kept naming the install's push token, so a push or a ring could go twice or to a retired token. Registering or refreshing a token now deletes the same account's other-device rows naming that same token, in the same transaction ([the rule](docs/wiki/sessions.md)).
