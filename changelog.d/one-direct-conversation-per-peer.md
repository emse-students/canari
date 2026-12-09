### Fixed - starting a conversation with someone could create two 1:1s with the same person

A start for a person already being started now joins the running one, the server answers a second 1:1 creation with the live one instead of writing it, and an orphan 1:1 nobody is seated in no longer blocks a new start, and a new group is no longer created while the MLS state is handed to the background engines ([chat-delivery](docs/wiki/services/chat-delivery.md#one-live-11-per-creator-and-peer-2026-12-09)).
