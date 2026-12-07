### Fixed - offline, the mail directory and the draft save no longer say the session expired

With the network off after a cold start, the recipient lookup (one call per keystroke) and the draft save answered "La session mail a expiré": the session was still waiting on a password ask raised before the device key was held. The call now renews it itself, so a missing network reads "pas de connexion", and the lookup is not asked while the mailbox is known unreachable ([the mechanism](docs/wiki/mail-client.md#a-transport-failure-is-not-an-expired-session-2026-12-07)).
