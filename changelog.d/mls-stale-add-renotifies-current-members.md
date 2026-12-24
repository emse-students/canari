### Fixed - a refused stale background Add wakes the group's current devices, once per epoch

When a phone's background Add is refused `epoch_mismatch`, the other devices of the group that hold the current epoch are sent the `welcome_request_pending` wake, never the refusing phone nor the requester ([admission catch-up](docs/wiki/services/chat-delivery-mls-background-admission-catch-up.md#a-refused-stale-add-wakes-the-current-members-2026-12-24)).
