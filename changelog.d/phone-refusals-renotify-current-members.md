### Fixed - a phone that cannot answer a welcome request now has the group's other devices answer it

When a shut phone refused a request because it was behind its group (`catch-up-too-far`, or an Add that would strand its queue), nobody else was asked and the new device waited for that phone's app. The server now wakes the group's current devices for both refusals, once per epoch ([catch-up](docs/wiki/services/chat-delivery-mls-background-admission-catch-up.md#a-refused-stale-add-wakes-the-current-members-2026-12-24)).
