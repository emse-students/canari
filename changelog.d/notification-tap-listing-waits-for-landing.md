### Changed - a notification tap on a killed app is no longer slowed by the community listing

The post-login community listing waits until a DM or group landing is on screen, so its requests and drawing no longer share the main thread with the conversation's first mount; a salon landing and every other start are unchanged ([notification-to-conversation-latency](docs/wiki/frontend/notification-to-conversation-latency.md#f14---the-community-listing-waits-for-a-dm-or-group-landing-to-be-on-screen-2026-12-06-read-owed)).
