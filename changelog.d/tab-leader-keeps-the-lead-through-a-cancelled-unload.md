### Fixed - a tab that cancels leaving keeps the lead of the encrypted messaging

The leader tab let go of its lock on `beforeunload`, which an unsaved-changes prompt or a `mailto:`
link fires without the page leaving; it now lets go at the `pagehide` that confirms the departure
([chat](docs/wiki/frontend/modules/chat.md#the-lead-is-released-when-the-page-leaves-never-at-beforeunload-2026-11-29)).
