### Added - presence dots update from the gateway instead of a ten-second poll

A socket that declares `presence-push-1` is told by the gateway when a watched user goes online or offline (one event per USER, not per device), and re-checks its audience every minute; a gateway without the capability keeps the poll ([chat-gateway-presence](docs/wiki/services/chat-gateway-presence.md)).
