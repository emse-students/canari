### Fixed - a shared phone's previous account no longer keeps its calls ringing there

Registering a push destination now deletes any other account's row naming the same token or PushKit token, and the expired-session sweep ends the device's push registration like every other revocation ([sessions](docs/wiki/sessions.md)).
