### Fixed - the presence audience question no longer crosses the host WAF's 1000-leaf limit

The question the gateway sends to chat-delivery and social-service is `{ viewerId, userIds }`, so 1000 ids made 1001 leaves. The one shared bound is now 999 in the gateway, both services, the contract file and the client's split ([chat-gateway-presence](docs/wiki/services/chat-gateway-presence.md)).
