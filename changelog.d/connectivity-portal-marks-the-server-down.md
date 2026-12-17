### Fixed - behind a captive portal the app now knows it is offline, and sends resume when the portal ends

A send, a commit or the version probe answered by a portal's page marks the server unreachable, so the
end of the portal is a reconnect and a kept send leaves at once instead of waiting up to a minute
([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#22-only-our-apis-answer-proves-the-server-is-there-2026-11-01)).
