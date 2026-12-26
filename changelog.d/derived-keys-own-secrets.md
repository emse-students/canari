### Changed - the keys derived from the platform secret each have a secret of their own

The CanaQuiz guest pass, the usage dashboard key, the erased-owner record and the anonymous-deposit challenge no longer derive from `JWT_SECRET`, which social-service no longer receives. Four new secrets must exist on each estate before the deploy; guest passes end once and the usage count doubles once at the switch ([access token keys](docs/wiki/access-token-keys.md#the-derived-keys-have-their-own-secrets-2026-12-26)).
