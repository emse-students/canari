### Fixed - the call-service curve25519-dalek 4.1.3 audit ignore is retired

webrtc 0.17.5 no longer pulls curve25519-dalek 4.1.3, so the RUSTSEC-2026-0620 ignore in call-service was dead and failed the retirement check; it is deleted ([cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
