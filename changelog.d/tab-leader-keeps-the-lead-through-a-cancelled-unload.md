### Fixed - a tab that cancels leaving keeps the lead of the encrypted messaging, and its connection

The leader tab let go of its lock, and told the gateway it was leaving, on `beforeunload`, which an
unsaved-changes prompt or a `mailto:` link fires without the page leaving; both now happen at the
`pagehide` that confirms the departure, and a reload's page waits for its predecessor's lock
([chat](docs/wiki/frontend/modules/chat.md#the-lead-is-released-when-the-page-leaves-never-at-beforeunload-2026-11-29)).
