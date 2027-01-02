### Fixed - a group no longer stays titled "Group" when drawn before the session was ready or joined by external commit

Its title is read when the session binds and after an external join, and while nobody is known it shows the group icon, not "GR" ([naming](docs/wiki/frontend/modules/chat-new-conversations.md#unnamed-groups-no-name-stored-members-first-names-drawn)).
