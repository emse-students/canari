### Changed - a suspended account's open chat socket is closed by the server

Suspending an account now publishes an event the chat gateways answer by closing every socket that account already
holds (close code 4403, `ACCOUNT_SUSPENDED`), instead of leaving it open until the client noticed
([account-suspension](docs/wiki/services/account-suspension.md#what-the-person-sees)). The retirement of the comments
switch keeps its `PUT comments` shim and tolerant client branches: the floor (`1.12.0`) has not passed the stable that
retired it ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
