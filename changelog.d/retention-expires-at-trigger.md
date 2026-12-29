### Added - salon messages, their deletion traces and in-app notifications have retention settings, stamped by a database trigger

Three more durations are admin settings and rendered by the privacy policy; each row's expiry is stamped at its insert, so a changed duration never moves a stored row, and a row with no usable setting fails loudly ([decision](docs/wiki/decisions/retention-expiry-by-trigger.md)). Migration 263 (the backfill) is held for review.
