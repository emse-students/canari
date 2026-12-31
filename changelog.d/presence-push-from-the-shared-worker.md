### Changed - the shared worker forwards presence push to the tabs

The worker that will hold the web socket now hands presence frames to every tab and carries their watches back as one union, so a web tab will not wait for the poll once the worker switch is on ([chat-gateway-presence](docs/wiki/services/chat-gateway-presence.md)).
