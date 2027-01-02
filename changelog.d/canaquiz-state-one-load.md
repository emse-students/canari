### Fixed - CanaQuiz screens no longer each load the whole room

Every transition made all 100 screens read the game at once, 600 queries and about half a second of server CPU. Readers arriving together now share one load, and an expired question is closed once ([measurement](docs/wiki/frontend/modules/canaquiz-load-run.md#state-reads-one-load-for-the-whole-room-2027-01-02)).
