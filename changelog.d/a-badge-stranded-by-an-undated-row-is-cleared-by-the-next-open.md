### Fixed - a direct badge held by a push preview stored undated is cleared by the next open

A row already stored without a server time (an iOS banner opened before the dating fix) kept its badge through every boot: the read mark is bounded by dated rows. Opening the conversation now covers such a row locally (the count-only read seed, never a mark), so the next boot derives 0 while a message not yet seen still counts ([the rule](docs/wiki/frontend/modules/chat.md#an-undated-push-preview-held-a-badge-through-every-open-2026-12-07)).
