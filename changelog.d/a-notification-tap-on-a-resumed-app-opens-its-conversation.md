### Fixed - tapping a notification while the app is in the background opens the conversation, not only the tab

With another conversation open, the tap routed to the right tab and then lost its target (the thread's overlay close ended the landing). A navigation no longer ends it; only the reader's Back does ([latency](docs/wiki/frontend/notification-to-conversation-latency.md#a-tap-on-a-resumed-app-opened-the-tab-and-no-conversation-owners-log-2026-12-09)).
