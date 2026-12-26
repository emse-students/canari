### Changed - every new key package advertises the conversation-kind capability

Groundwork for deciding a conversation's identity (1:1 or group) from signed MLS state instead of the server's label: new key packages and external-join leaves list a private extension type, which changes nothing for users and lets old clients keep joining every group ([design](docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md)).
