### Changed - call-service drops two retired audit ignores

The webrtc 0.17.4 bump removed `crypto-bigint` 0.5.5 and `pin-utils` from call-service, so the `RUSTSEC-2026-0387` and `RUSTSEC-2026-0441` ignores were dead and the audit step refused them; both entries are deleted ([cicd](docs/wiki/cicd.md)).
