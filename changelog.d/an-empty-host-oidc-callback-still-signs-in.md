### Fixed - sign-in on Android 15 Chrome, whose callback arrives as `fr.emse.canari:///callback`

Chrome hands the OIDC callback over with an empty host and the name in the path, so the router called it an unknown host and never exchanged the code. The router now reads that spelling as `fr.emse.canari://callback`; state and PKCE are still verified by the exchange ([mobile](docs/wiki/frontend/mobile.md)).
