### Fixed - a new gateway replica joins the rotation only once the mail upstream's name resolves

After a deploy the first minutes of Mail could answer 502: the replica answered its health check before its resolver could name the school server, so the rotation sent it Mail opens it could not serve. `/api/health` now answers 503 while the relay is on and the name does not resolve, latched once it has ([the gate](docs/wiki/mail-client-transport.md#the-relay-is-ready-when-its-upstream-name-resolves-2026-12-24)).
