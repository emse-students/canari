### Changed - a notification tap on a killed app opens its conversation without waiting for MLS or the network

The salon is selected from the device copy at router-ready, the tapped message is drawn from the push cache once the device is confirmed (never written after a wipe), and an opening ask is consumed once by a mounted page instead of replaying on tab switches ([latency](docs/wiki/frontend/notification-to-conversation-latency.md#a-killed-app-tap-selects-from-the-device-copy-and-draws-the-tapped-message-before-mls-2026-12-09-reading-owed)).
