### Changed - a session now stays signed in for 30 days of idleness instead of 7

Owner decision of 2026-12-14: the idle lifetime of a session, its refresh cookie and its retention all follow `SESSION_TTL_SECONDS`, now one month; the passing-computer 12 h is unchanged ([decision](docs/wiki/decisions/2026-12-14/session-idle-lifetime-one-month.md)).
